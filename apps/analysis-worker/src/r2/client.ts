// The worker's R2 client (phase-10 plan §7.9 "Cloudflare R2 … multipart upload (worker), `@aws-sdk/client-s3` +
// `lib-storage`"; §8.12 `r2_delete`; §7.8 R2_SWEEP). One S3Client per settings object, path-style, region `auto`, on
// `https://<account>.r2.cloudflarestorage.com` or the local S3 fake named by R2_ENDPOINT (config/env.ts refuses that
// override with APP_ENV=production). Checksums only WHEN_REQUIRED: R2 (and the fake) take a plain signed PUT, and the
// SDK's default CRC trailers (aws-chunked bodies) are not needed for an archive we write once.
//
// The helpers list by prefix (ListObjectsV2, 1,000 keys a page, continuation tokens) and delete key by key with a
// small concurrency (DeleteObject: what R2 and the fake both answer the same way; a missing key is a success). Errors
// carry the S3 status only, never a credential or a signed URL.
import { DeleteObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import type { AccountSettings } from "../config/env";

export type R2Settings = NonNullable<AccountSettings["r2"]>;

/** A listed object (what the sweeps and the purge need). */
export interface R2Object {
  key: string;
  size: number;
  lastModified: Date | null;
}

/** One SDK request's timeout (each multipart part has its own). */
export const R2_REQUEST_TIMEOUT_MS = 30_000;
/** Concurrent DeleteObject calls of one prefix delete. */
export const R2_DELETE_CONCURRENCY = 8;
/** ListObjectsV2 page size (the S3 maximum). */
export const R2_LIST_PAGE = 1_000;

const clients = new WeakMap<R2Settings, S3Client>();

/** The S3 client of these settings (one per settings object, reused across jobs). */
export function r2Client(r2: R2Settings): S3Client {
  const cached = clients.get(r2);
  if (cached) return cached;
  const client = new S3Client({
    region: "auto",
    endpoint: r2.endpoint,
    forcePathStyle: true,
    credentials: { accessKeyId: r2.accessKeyId, secretAccessKey: r2.secretAccessKey },
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    maxAttempts: 3,
  });
  clients.set(r2, client);
  return client;
}

/** A failed R2 call, described without anything secret. */
export class R2Error extends Error {
  constructor(
    readonly op: string,
    readonly status: number | null,
    cause?: unknown,
  ) {
    super(`r2 ${op} failed${status === null ? "" : ` (${status})`}`, { cause });
    this.name = "R2Error";
  }
}

function statusOf(error: unknown): number | null {
  const meta = (error as { $metadata?: { httpStatusCode?: unknown } } | null)?.$metadata;
  return typeof meta?.httpStatusCode === "number" ? meta.httpStatusCode : null;
}

function signalWithTimeout(signal: AbortSignal | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(R2_REQUEST_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/** Every object under `prefix`, page by page (at most `limit` objects when given). */
export async function* listObjects(
  client: S3Client,
  bucket: string,
  prefix: string,
  opts: { limit?: number; signal?: AbortSignal } = {},
): AsyncGenerator<R2Object> {
  let token: string | undefined;
  let seen = 0;
  do {
    let page;
    try {
      page = await client.send(
        new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, MaxKeys: R2_LIST_PAGE, ContinuationToken: token }),
        { abortSignal: signalWithTimeout(opts.signal) },
      );
    } catch (error) {
      throw new R2Error("list", statusOf(error), error);
    }
    for (const o of page.Contents ?? []) {
      if (!o.Key) continue;
      yield { key: o.Key, size: Number(o.Size ?? 0), lastModified: o.LastModified ?? null };
      seen++;
      if (opts.limit !== undefined && seen >= opts.limit) return;
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
}

/** Deletes one key (a key that is already gone counts as deleted). */
export async function deleteObject(client: S3Client, bucket: string, key: string, signal?: AbortSignal): Promise<void> {
  try {
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: signalWithTimeout(signal) });
  } catch (error) {
    if (statusOf(error) === 404) return;
    throw new R2Error("delete", statusOf(error), error);
  }
}

/** Deletes `keys` with R2_DELETE_CONCURRENCY calls in flight; returns how many were deleted. */
export async function deleteObjects(client: S3Client, bucket: string, keys: readonly string[], signal?: AbortSignal): Promise<number> {
  let next = 0;
  let done = 0;
  const lane = async () => {
    while (next < keys.length) {
      const key = keys[next++]!;
      await deleteObject(client, bucket, key, signal);
      done++;
    }
  };
  await Promise.all(Array.from({ length: Math.min(R2_DELETE_CONCURRENCY, keys.length) }, lane));
  return done;
}

/**
 * Deletes each of `keys` independently (R2_DELETE_CONCURRENCY in flight): a refused delete (e.g. a bucket lock that has
 * not expired) does not stop the others. Returns the deleted count and the refused keys; an abort still throws.
 */
export async function deleteEach(
  client: S3Client,
  bucket: string,
  keys: readonly string[],
  signal?: AbortSignal,
): Promise<{ deleted: number; refused: { key: string; status: number | null }[] }> {
  let next = 0;
  let deleted = 0;
  const refused: { key: string; status: number | null }[] = [];
  const lane = async () => {
    while (next < keys.length) {
      const key = keys[next++]!;
      try {
        await deleteObject(client, bucket, key, signal);
        deleted++;
      } catch (error) {
        if (signal?.aborted) throw error;
        refused.push({ key, status: error instanceof R2Error ? error.status : null });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(R2_DELETE_CONCURRENCY, keys.length) }, lane));
  return { deleted, refused: refused.sort((a, b) => a.key.localeCompare(b.key)) };
}

/**
 * Deletes everything under `prefix` (list a page, delete it, list again until the listing is empty: the purge's
 * "done when the listing is empty"). Returns how many objects went.
 */
export async function deletePrefix(client: S3Client, bucket: string, prefix: string, signal?: AbortSignal): Promise<number> {
  if (!prefix.endsWith("/") || prefix.length < 3) throw new Error(`deletePrefix: refusing the prefix "${prefix}"`);
  let total = 0;
  for (let pass = 0; pass < DELETE_PREFIX_MAX_PASSES; pass++) {
    const keys: string[] = [];
    for await (const o of listObjects(client, bucket, prefix, { limit: R2_LIST_PAGE, ...(signal ? { signal } : {}) })) keys.push(o.key);
    if (keys.length === 0) return total;
    total += await deleteObjects(client, bucket, keys, signal);
  }
  // The listing never emptied (a store that answers deletes but keeps the objects): a failure the caller retries.
  throw new R2Error("delete-prefix", null);
}

/** At most this many list-and-delete passes (1,000 objects each) per prefix and call. */
export const DELETE_PREFIX_MAX_PASSES = 50;
