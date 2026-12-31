// A local S3-compatible fake for the R2 tests (phase-10 plan D11, D12; build plan WP1 "Avatar upload proven against the
// local S3 fake (presign headers enforced)"). An outside party, so a fake is allowed (the owner's real-data rule); it
// enforces what R2 enforces for us:
//   - query-signed requests (presigned PUT/GET): the SigV4 signature is recomputed from the request as received (the
//     signed headers' VALUES as the client sent them), so a PUT with another content-type or content-length than the
//     presign covered fails 403 SignatureDoesNotMatch, and an expired URL fails 403 too;
//   - header-signed requests (the server's HEAD and DELETE through aws4fetch's AwsClient) are verified the same way.
// Objects live in memory with their content-type; HEAD answers content-length and content-type; CORS answers the
// browser's preflight (the e2e upload runs from a page). Path-style only: `/<bucket>/<key>`.
// P10-WP5: the analysis worker's @aws-sdk/client-s3 + lib-storage calls on the same server (the e2e export, purge and
// sweep): ListObjectsV2 (`GET /<bucket>/?list-type=2&prefix=…`, continuation tokens) and multipart uploads
// (CreateMultipartUpload / UploadPart / CompleteMultipartUpload / AbortMultipartUpload), header-signed like the rest.
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { AwsV4Signer } from "aws4fetch";

export type S3Fake = {
  url: string;
  port: number;
  objects: Map<string, { body: Buffer; contentType: string }>;
  /** Every request as `METHOD path → status` (the tests read it). */
  log: string[];
  close(): Promise<void>;
};

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    req.on("data", (c: Buffer) => parts.push(c));
    req.on("end", () => resolve(Buffer.concat(parts)));
    req.on("error", reject);
  });
}

async function verifyQuery(req: IncomingMessage, url: URL, creds: { accessKeyId: string; secretAccessKey: string }, nowMs: number): Promise<string | null> {
  const p = url.searchParams;
  const sig = p.get("X-Amz-Signature");
  const date = p.get("X-Amz-Date");
  const expires = Number(p.get("X-Amz-Expires") ?? "0");
  const signedHeaders = (p.get("X-Amz-SignedHeaders") ?? "").split(";").filter(Boolean);
  if (!sig || !date) return "missing signature";
  const at = Date.parse(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${date.slice(9, 11)}:${date.slice(11, 13)}:${date.slice(13, 15)}Z`);
  if (!Number.isFinite(at) || nowMs > at + expires * 1000) return "expired";
  const unsigned = new URL(url);
  unsigned.searchParams.delete("X-Amz-Signature");
  for (const k of ["X-Amz-Date", "X-Amz-Algorithm", "X-Amz-Credential", "X-Amz-SignedHeaders"]) unsigned.searchParams.delete(k);
  const headers: Record<string, string> = {};
  for (const h of signedHeaders) if (h !== "host") headers[h] = String(req.headers[h] ?? "");
  const signer = new AwsV4Signer({
    method: req.method ?? "GET",
    url: unsigned.toString(),
    headers,
    accessKeyId: creds.accessKeyId,
    secretAccessKey: creds.secretAccessKey,
    service: "s3",
    region: "auto",
    datetime: date,
    signQuery: true,
    allHeaders: true,
  });
  const expected = await signer.signature();
  return expected === sig ? null : "signature mismatch";
}

async function verifyHeader(req: IncomingMessage, url: URL, creds: { accessKeyId: string; secretAccessKey: string }): Promise<string | null> {
  const auth = String(req.headers.authorization ?? "");
  const m = /SignedHeaders=([^,]+), Signature=([0-9a-f]+)/.exec(auth);
  const date = String(req.headers["x-amz-date"] ?? "");
  if (!m || !date) return "missing authorization";
  const signedHeaders = m[1]!.split(";");
  const headers: Record<string, string> = {};
  for (const h of signedHeaders) if (h !== "host") headers[h] = String(req.headers[h] ?? "");
  const signer = new AwsV4Signer({
    method: req.method ?? "GET",
    url: url.toString(),
    headers,
    accessKeyId: creds.accessKeyId,
    secretAccessKey: creds.secretAccessKey,
    service: "s3",
    region: "auto",
    datetime: date,
    allHeaders: true,
  });
  const expected = await signer.signature();
  return expected === m[2] ? null : "signature mismatch";
}

/** Starts the fake on 127.0.0.1 (port 0 = any free port; the e2e passes its fixed port). */
/** The public media host path of the fake (`NEXT_PUBLIC_MEDIA_URL=<fake url>/_media`). */
export const MEDIA_PREFIX = "/_media/";

const xmlEscape = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export async function startS3Fake(creds: { accessKeyId: string; secretAccessKey: string }, port = 0): Promise<S3Fake> {
  const objects = new Map<string, { body: Buffer; contentType: string }>();
  const uploads = new Map<string, { key: string; contentType: string; parts: Map<number, Buffer> }>();
  const log: string[] = [];
  const server: Server = createServer(async (req, res) => {
    const origin = req.headers.origin;
    if (origin) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Methods", "PUT, GET, HEAD");
      res.setHeader("Access-Control-Allow-Headers", "content-type");
      res.setHeader("Access-Control-Max-Age", "60");
    }
    const host = req.headers.host ?? "127.0.0.1";
    const url = new URL(req.url ?? "/", `http://${host}`);
    const done = (status: number, body = "") => {
      log.push(`${req.method} ${url.pathname} → ${status}`);
      res.statusCode = status;
      res.end(body);
    };
    if (req.method === "OPTIONS") return done(204);
    // The public media host (NEXT_PUBLIC_MEDIA_URL = `<fake>/_media`): an unsigned GET of `<key>` from any bucket, as the
    // media bucket's custom domain serves it (the e2e avatar <img>); the S3 API paths below stay signed.
    if (req.method === "GET" && url.pathname.startsWith(MEDIA_PREFIX)) {
      const rest = decodeURIComponent(url.pathname.slice(MEDIA_PREFIX.length));
      const hit = [...objects.entries()].find(([k]) => k.endsWith(`/${rest}`));
      if (!hit) return done(404);
      res.setHeader("content-type", hit[1].contentType);
      log.push(`GET ${url.pathname} → 200`);
      res.statusCode = 200;
      return res.end(hit[1].body);
    }
    const key = decodeURIComponent(url.pathname.slice(1));
    try {
      const problem = url.searchParams.has("X-Amz-Signature") ? await verifyQuery(req, url, creds, Date.now()) : await verifyHeader(req, url, creds);
      if (problem) return done(403, `<Error><Code>SignatureDoesNotMatch</Code><Message>${problem}</Message></Error>`);
      const q = url.searchParams;
      // ListObjectsV2 on a bucket (`/<bucket>/` or `/<bucket>`).
      if (req.method === "GET" && q.get("list-type") === "2" && !key.replace(/\/$/, "").includes("/")) {
        const bucket = key.replace(/\/$/, "");
        const prefix = q.get("prefix") ?? "";
        const max = Math.min(Number(q.get("max-keys") ?? "1000") || 1000, 1000);
        const after = q.get("continuation-token") ? Buffer.from(q.get("continuation-token")!, "base64url").toString("utf8") : (q.get("start-after") ?? "");
        const all = [...objects.entries()]
          .filter(([k]) => k.startsWith(`${bucket}/`))
          .map(([k, o]) => [k.slice(bucket.length + 1), o] as const)
          .filter(([k]) => k.startsWith(prefix) && k > after)
          .sort((x, y) => (x[0] < y[0] ? -1 : 1));
        const page = all.slice(0, max);
        const truncated = all.length > max;
        const contents = page
          .map(([k, o]) => `<Contents><Key>${xmlEscape(k)}</Key><LastModified>${new Date().toISOString()}</LastModified><Size>${o.body.length}</Size></Contents>`)
          .join("");
        const next = truncated ? `<NextContinuationToken>${Buffer.from(page[page.length - 1]![0]).toString("base64url")}</NextContinuationToken>` : "";
        res.setHeader("content-type", "application/xml");
        return done(200, `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>${xmlEscape(bucket)}</Name><Prefix>${xmlEscape(prefix)}</Prefix><KeyCount>${page.length}</KeyCount><MaxKeys>${max}</MaxKeys><IsTruncated>${truncated}</IsTruncated>${contents}${next}</ListBucketResult>`);
      }
      // Multipart uploads (lib-storage's Upload for bodies over one part).
      if (req.method === "POST" && q.has("uploads")) {
        const uploadId = Math.random().toString(36).slice(2) + Date.now().toString(36);
        uploads.set(uploadId, { key, contentType: String(req.headers["content-type"] ?? "application/octet-stream"), parts: new Map() });
        res.setHeader("content-type", "application/xml");
        return done(200, `<?xml version="1.0" encoding="UTF-8"?><InitiateMultipartUploadResult><Key>${xmlEscape(key)}</Key><UploadId>${uploadId}</UploadId></InitiateMultipartUploadResult>`);
      }
      if (q.has("uploadId")) {
        const upload = uploads.get(q.get("uploadId")!);
        if (!upload) return done(404, "<Error><Code>NoSuchUpload</Code></Error>");
        if (req.method === "PUT" && q.has("partNumber")) {
          upload.parts.set(Number(q.get("partNumber")), await readBody(req));
          res.setHeader("etag", `"p${q.get("partNumber")}"`);
          return done(200);
        }
        if (req.method === "POST") {
          await readBody(req);
          const ordered = [...upload.parts.entries()].sort((x, y) => x[0] - y[0]).map(([, b]) => b);
          objects.set(upload.key, { body: Buffer.concat(ordered), contentType: upload.contentType });
          uploads.delete(q.get("uploadId")!);
          res.setHeader("content-type", "application/xml");
          return done(200, `<?xml version="1.0" encoding="UTF-8"?><CompleteMultipartUploadResult><Key>${xmlEscape(upload.key)}</Key><ETag>"done"</ETag></CompleteMultipartUploadResult>`);
        }
        if (req.method === "DELETE") {
          uploads.delete(q.get("uploadId")!);
          return done(204);
        }
      }
      if (req.method === "PUT") {
        const body = await readBody(req);
        const declared = Number(req.headers["content-length"] ?? "NaN");
        if (declared !== body.length) return done(400, "<Error><Code>IncompleteBody</Code></Error>");
        objects.set(key, { body, contentType: String(req.headers["content-type"] ?? "application/octet-stream") });
        return done(200);
      }
      const obj = objects.get(key);
      if (req.method === "HEAD") {
        if (!obj) return done(404);
        res.setHeader("content-length", String(obj.body.length));
        res.setHeader("content-type", obj.contentType);
        log.push(`HEAD ${url.pathname} → 200`);
        res.statusCode = 200;
        return res.end();
      }
      if (req.method === "GET") {
        if (!obj) return done(404);
        res.setHeader("content-type", obj.contentType);
        log.push(`GET ${url.pathname} → 200`);
        res.statusCode = 200;
        return res.end(obj.body);
      }
      if (req.method === "DELETE") {
        objects.delete(key);
        return done(204);
      }
      return done(405);
    } catch {
      return done(500);
    }
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const actual = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${actual}`,
    port: actual,
    objects,
    log,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

