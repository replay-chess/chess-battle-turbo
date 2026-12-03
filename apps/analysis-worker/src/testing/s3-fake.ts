// A local S3-compatible fake for the worker's R2 tests (P10-WP5: the export upload, the purge's `r2_delete`, the
// R2_SWEEP). R2 is an outside party, so a fake is allowed (the owner's real-data rule); never real R2. Path-style only
// (`/<bucket>/<key>`), objects in memory. It answers what the worker's @aws-sdk/client-s3 + lib-storage send:
//   PutObject (plain or `aws-chunked` bodies), CreateMultipartUpload / UploadPart / CompleteMultipartUpload /
//   AbortMultipartUpload, GetObject, HeadObject, ListObjectsV2 (prefix, max-keys, continuation), DeleteObject,
//   DeleteObjects.
// Every signed request must carry an `Authorization: AWS4-HMAC-SHA256 Credential=<accessKeyId>/…` header naming the
// fake's access key (a wrong key → 403), which is what proves the worker used the configured credentials; the
// signature itself is not recomputed (apps/web/test/helpers/s3-fake.ts does that for the web's presigned URLs).
// Tests can make the next calls of one operation fail (`failNext`) and backdate objects (`setLastModified`).
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export type S3Op = "put" | "create" | "part" | "complete" | "abort" | "get" | "head" | "list" | "delete" | "deleteMany";

export interface FakeObject {
  body: Buffer;
  contentType: string;
  lastModified: Date;
}

export interface S3Fake {
  url: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** `<bucket>/<key>` → object. */
  objects: Map<string, FakeObject>;
  /** Every request as `<op> <bucket>/<key> → status`. */
  log: string[];
  /** UploadPart calls answered (0 when every upload was a single PutObject). */
  partsUploaded: number;
  /** The next `count` calls of `op` answer `status` (default 503). */
  failNext(op: S3Op, count?: number, status?: number): void;
  setLastModified(bucket: string, key: string, at: Date): void;
  keys(bucket: string, prefix?: string): string[];
  close(): Promise<void>;
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    req.on("data", (c: Buffer) => parts.push(c));
    req.on("end", () => resolve(Buffer.concat(parts)));
    req.on("error", reject);
  });
}

/** Decodes an `aws-chunked` body (`<hex size>[;chunk-signature=…]\r\n<data>\r\n … 0\r\n[trailers]\r\n`). */
export function decodeAwsChunked(raw: Buffer): Buffer {
  const out: Buffer[] = [];
  let at = 0;
  for (;;) {
    const eol = raw.indexOf("\r\n", at);
    if (eol < 0) break;
    const size = parseInt(raw.subarray(at, eol).toString("ascii").split(";")[0]!, 16);
    if (!Number.isFinite(size) || size === 0) break;
    out.push(raw.subarray(eol + 2, eol + 2 + size));
    at = eol + 2 + size + 2;
  }
  return Buffer.concat(out);
}

const xmlEscape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export async function startS3Fake(port = 0): Promise<S3Fake> {
  const accessKeyId = `AKFAKE${randomBytes(6).toString("hex").toUpperCase()}`;
  const secretAccessKey = randomBytes(24).toString("base64");
  const objects = new Map<string, FakeObject>();
  const uploads = new Map<string, { key: string; contentType: string; parts: Map<number, Buffer> }>();
  const failures = new Map<S3Op, { count: number; status: number }>();
  const log: string[] = [];
  let partsUploaded = 0;

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://fake");
    const [bucket = "", ...rest] = url.pathname.slice(1).split("/");
    const key = decodeURIComponent(rest.join("/"));
    const q = url.searchParams;
    const method = req.method ?? "GET";
    const op: S3Op =
      method === "PUT"
        ? q.has("partNumber")
          ? "part"
          : "put"
        : method === "POST"
          ? q.has("uploads")
            ? "create"
            : q.has("delete")
              ? "deleteMany"
              : "complete"
          : method === "DELETE"
            ? q.has("uploadId")
              ? "abort"
              : "delete"
            : method === "HEAD"
              ? "head"
              : key === ""
                ? "list"
                : "get";
    const send = (status: number, body = "", headers: Record<string, string> = {}) => {
      log.push(`${op} ${bucket}/${key} → ${status}`);
      res.writeHead(status, { ...(body ? { "content-type": "application/xml" } : {}), ...headers });
      res.end(body);
    };
    const auth = String(req.headers.authorization ?? "");
    if (!auth.startsWith("AWS4-HMAC-SHA256 ") || !auth.includes(`Credential=${accessKeyId}/`)) {
      return send(403, "<Error><Code>InvalidAccessKeyId</Code></Error>");
    }
    const fault = failures.get(op);
    if (fault && fault.count > 0) {
      fault.count--;
      await readBody(req);
      return send(fault.status, `<Error><Code>InternalError</Code><Message>fault</Message></Error>`);
    }
    const id = `${bucket}/${key}`;
    const body = async () => {
      const raw = await readBody(req);
      const encoding = String(req.headers["content-encoding"] ?? "");
      const sha = String(req.headers["x-amz-content-sha256"] ?? "");
      return encoding.includes("aws-chunked") || sha.startsWith("STREAMING-") ? decodeAwsChunked(raw) : raw;
    };
    switch (op) {
      case "put": {
        objects.set(id, { body: await body(), contentType: String(req.headers["content-type"] ?? "application/octet-stream"), lastModified: new Date() });
        return send(200, "", { etag: `"${randomBytes(8).toString("hex")}"` });
      }
      case "create": {
        const uploadId = randomBytes(12).toString("hex");
        uploads.set(uploadId, { key: id, contentType: String(req.headers["content-type"] ?? "application/octet-stream"), parts: new Map() });
        return send(
          200,
          `<?xml version="1.0" encoding="UTF-8"?><InitiateMultipartUploadResult><Bucket>${xmlEscape(bucket)}</Bucket><Key>${xmlEscape(key)}</Key><UploadId>${uploadId}</UploadId></InitiateMultipartUploadResult>`,
        );
      }
      case "part": {
        const u = uploads.get(q.get("uploadId") ?? "");
        if (!u) return send(404, "<Error><Code>NoSuchUpload</Code></Error>");
        u.parts.set(Number(q.get("partNumber")), await body());
        partsUploaded++;
        return send(200, "", { etag: `"p${q.get("partNumber")}"` });
      }
      case "complete": {
        await readBody(req);
        const uploadId = q.get("uploadId") ?? "";
        const u = uploads.get(uploadId);
        if (!u) return send(404, "<Error><Code>NoSuchUpload</Code></Error>");
        const ordered = [...u.parts.entries()].sort((a, b) => a[0] - b[0]).map(([, b]) => b);
        objects.set(u.key, { body: Buffer.concat(ordered), contentType: u.contentType, lastModified: new Date() });
        uploads.delete(uploadId);
        return send(
          200,
          `<?xml version="1.0" encoding="UTF-8"?><CompleteMultipartUploadResult><Bucket>${xmlEscape(bucket)}</Bucket><Key>${xmlEscape(key)}</Key><ETag>"done"</ETag></CompleteMultipartUploadResult>`,
        );
      }
      case "abort": {
        uploads.delete(q.get("uploadId") ?? "");
        return send(204);
      }
      case "get": {
        const o = objects.get(id);
        if (!o) return send(404, "<Error><Code>NoSuchKey</Code></Error>");
        log.push(`get ${id} → 200`);
        res.writeHead(200, { "content-type": o.contentType, "content-length": String(o.body.length), "last-modified": o.lastModified.toUTCString() });
        return res.end(o.body);
      }
      case "head": {
        const o = objects.get(id);
        if (!o) return send(404);
        log.push(`head ${id} → 200`);
        res.writeHead(200, { "content-type": o.contentType, "content-length": String(o.body.length), "last-modified": o.lastModified.toUTCString() });
        return res.end();
      }
      case "list": {
        const prefix = q.get("prefix") ?? "";
        const max = Math.min(Number(q.get("max-keys") ?? "1000") || 1000, 1000);
        const after = q.get("continuation-token") ? Buffer.from(q.get("continuation-token")!, "base64url").toString("utf8") : (q.get("start-after") ?? "");
        const all = [...objects.entries()]
          .filter(([k]) => k.startsWith(`${bucket}/`))
          .map(([k, o]) => [k.slice(bucket.length + 1), o] as const)
          .filter(([k]) => k.startsWith(prefix) && k > after)
          .sort((a, b) => (a[0] < b[0] ? -1 : 1));
        const page = all.slice(0, max);
        const truncated = all.length > max;
        const contents = page
          .map(([k, o]) => `<Contents><Key>${xmlEscape(k)}</Key><LastModified>${o.lastModified.toISOString()}</LastModified><Size>${o.body.length}</Size><StorageClass>STANDARD</StorageClass></Contents>`)
          .join("");
        const next = truncated ? `<NextContinuationToken>${Buffer.from(page[page.length - 1]![0]).toString("base64url")}</NextContinuationToken>` : "";
        return send(
          200,
          `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><Name>${xmlEscape(bucket)}</Name><Prefix>${xmlEscape(prefix)}</Prefix><KeyCount>${page.length}</KeyCount><MaxKeys>${max}</MaxKeys><IsTruncated>${truncated}</IsTruncated>${contents}${next}</ListBucketResult>`,
        );
      }
      case "delete": {
        objects.delete(id);
        return send(204);
      }
      case "deleteMany": {
        const xml = (await body()).toString("utf8");
        const keys = [...xml.matchAll(/<Key>([^<]*)<\/Key>/g)].map((m) => m[1]!.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
        for (const k of keys) objects.delete(`${bucket}/${k}`);
        return send(
          200,
          `<?xml version="1.0" encoding="UTF-8"?><DeleteResult>${keys.map((k) => `<Deleted><Key>${xmlEscape(k)}</Key></Deleted>`).join("")}</DeleteResult>`,
        );
      }
    }
  };

  const server: Server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const actual = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${actual}`,
    accessKeyId,
    secretAccessKey,
    objects,
    log,
    get partsUploaded() {
      return partsUploaded;
    },
    failNext(op, count = 1, status = 503) {
      failures.set(op, { count, status });
    },
    setLastModified(bucket, key, at) {
      const o = objects.get(`${bucket}/${key}`);
      if (o) o.lastModified = at;
    },
    keys(bucket, prefix = "") {
      return [...objects.keys()].filter((k) => k.startsWith(`${bucket}/${prefix}`)).map((k) => k.slice(bucket.length + 1)).sort();
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
