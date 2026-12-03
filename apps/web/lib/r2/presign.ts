// R2 presigning on aws4fetch (phase-10 plan D11, D12, §7.3 ME-8 / ME-6b / ME-13c; consistency R-12: the one shared
// helper P12 also imports). Server-only by nature (it holds the R2 token); ~3 KB instead of the AWS SDK on web routes.
//
// - presignPut(): a SigV4 query-signed PUT whose signature covers `content-type` and `content-length` (allHeaders), so
//   the browser can upload only the declared type and exact size; the caller hands the same headers to the client.
// - presignGet(): a short-lived GET (export downloads, with `response-content-disposition`).
// - headObject() / deleteObject(): the ME-6b verification (the object exists, its size and type) and the best-effort
//   removal of the previous avatar.
//
// Endpoint: `https://<account>.r2.cloudflarestorage.com` path-style (`/<bucket>/<key>`), or `R2_ENDPOINT` — read only
// when test hooks are on and never in production (lib/p10/env.server.ts) — so tests run against a local S3-compatible
// fake that checks the same signatures (test/helpers/s3-fake.ts). Never real R2 in tests.
import { AwsClient, AwsV4Signer } from "aws4fetch";
import type { R2Settings } from "@/lib/p10/env.server";

/** R2's SigV4 region. */
export const R2_REGION = "auto";
export const R2_SERVICE = "s3";
/** HEAD / DELETE budget (the route's maxDuration is 30 s; a stuck R2 call must not hold it). */
export const R2_CALL_TIMEOUT_MS = 5_000;

export type R2Credentials = Pick<R2Settings, "accessKeyId" | "secretAccessKey" | "endpoint">;

/** `<endpoint>/<bucket>/<key>` with each key segment encoded (keys are `[a-z0-9/._-]` by construction). */
export function objectUrl(r2: Pick<R2Settings, "endpoint">, bucket: string, key: string): URL {
  if (!/^[A-Za-z0-9._-]{3,63}$/.test(bucket)) throw new RangeError("objectUrl: bad bucket name");
  if (key.length === 0 || key.length > 1024 || key.startsWith("/") || key.includes("..")) throw new RangeError("objectUrl: bad key");
  const path = key.split("/").map(encodeURIComponent).join("/");
  return new URL(`${r2.endpoint.replace(/\/+$/, "")}/${bucket}/${path}`);
}

function amzDate(now: Date): string {
  return now.toISOString().replace(/[:-]|\.\d{3}/g, "");
}

export type PresignedPut = {
  url: string;
  method: "PUT";
  /** The exact headers the PUT must carry (they are part of the signature). */
  headers: Record<string, string>;
  expiresAt: Date;
};

/**
 * A query-signed PUT for `key`: signed headers `host`, `content-length` (= `bytes`) and `content-type`, valid for
 * `expiresSec`. A PUT with another type or size fails R2's signature check (and the fake's).
 */
export async function presignPut(
  r2: R2Credentials,
  input: { bucket: string; key: string; contentType: string; bytes: number; expiresSec: number; now: Date },
): Promise<PresignedPut> {
  if (!Number.isInteger(input.bytes) || input.bytes <= 0) throw new RangeError("presignPut: bytes must be a positive integer");
  if (!Number.isInteger(input.expiresSec) || input.expiresSec <= 0 || input.expiresSec > 3_600) {
    throw new RangeError("presignPut: expiry must be within (0, 3600] s");
  }
  const url = objectUrl(r2, input.bucket, input.key);
  url.searchParams.set("X-Amz-Expires", String(input.expiresSec));
  const headers = { "content-length": String(input.bytes), "content-type": input.contentType };
  const signer = new AwsV4Signer({
    method: "PUT",
    url: url.toString(),
    headers,
    accessKeyId: r2.accessKeyId,
    secretAccessKey: r2.secretAccessKey,
    service: R2_SERVICE,
    region: R2_REGION,
    datetime: amzDate(input.now),
    signQuery: true,
    allHeaders: true,
  });
  const signed = await signer.sign();
  return {
    url: signed.url.toString(),
    method: "PUT",
    headers,
    expiresAt: new Date(input.now.getTime() + input.expiresSec * 1000),
  };
}

/** A query-signed GET (export downloads): `response-content-disposition` makes the browser save the file. */
export async function presignGet(
  r2: R2Credentials,
  input: { bucket: string; key: string; expiresSec: number; now: Date; downloadName?: string },
): Promise<string> {
  const url = objectUrl(r2, input.bucket, input.key);
  url.searchParams.set("X-Amz-Expires", String(input.expiresSec));
  if (input.downloadName) {
    const safe = input.downloadName.replace(/[^A-Za-z0-9._-]/g, "_");
    url.searchParams.set("response-content-disposition", `attachment; filename="${safe}"`);
  }
  const signer = new AwsV4Signer({
    method: "GET",
    url: url.toString(),
    accessKeyId: r2.accessKeyId,
    secretAccessKey: r2.secretAccessKey,
    service: R2_SERVICE,
    region: R2_REGION,
    datetime: amzDate(input.now),
    signQuery: true,
  });
  return (await signer.sign()).url.toString();
}

function client(r2: R2Credentials): AwsClient {
  return new AwsClient({ accessKeyId: r2.accessKeyId, secretAccessKey: r2.secretAccessKey, service: R2_SERVICE, region: R2_REGION, retries: 0 });
}

export type HeadResult = { exists: false } | { exists: true; bytes: number; contentType: string | null };

/** HEAD of one object (header-signed). 404 → `exists: false`; any other failure throws. */
export async function headObject(r2: R2Credentials, bucket: string, key: string): Promise<HeadResult> {
  const res = await client(r2).fetch(objectUrl(r2, bucket, key).toString(), {
    method: "HEAD",
    signal: AbortSignal.timeout(R2_CALL_TIMEOUT_MS),
  });
  if (res.status === 404) return { exists: false };
  if (!res.ok) throw new Error(`r2 head failed: ${res.status}`);
  const length = Number(res.headers.get("content-length") ?? "NaN");
  return { exists: true, bytes: Number.isFinite(length) ? length : Number.POSITIVE_INFINITY, contentType: res.headers.get("content-type") };
}

/** DELETE of one object; a missing object is not an error (S3 answers 204 either way). */
export async function deleteObject(r2: R2Credentials, bucket: string, key: string): Promise<void> {
  const res = await client(r2).fetch(objectUrl(r2, bucket, key).toString(), {
    method: "DELETE",
    signal: AbortSignal.timeout(R2_CALL_TIMEOUT_MS),
  });
  if (!res.ok && res.status !== 404) throw new Error(`r2 delete failed: ${res.status}`);
}
