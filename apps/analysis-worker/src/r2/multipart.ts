// Streaming uploads to R2 (phase-10 plan §8.13 step 2: "Stream a ZIP into @aws-sdk/lib-storage Upload (multipart,
// 8 MB parts, queue size 2) … memory bounded ≈ 20 MB"). The body is any Readable (the export's archiver stream); the
// SDK cuts it into parts as it arrives, keeps at most `queueSize` parts in flight, and sends a body smaller than one
// part as a single PutObject. Bytes are counted on the way through (the export row's `bytes`). An abort (SIGTERM, the
// job lost) aborts the upload, which deletes the parts already sent (`leavePartsOnError` false).
import { Transform, type Readable } from "node:stream";
import type { S3Client } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { R2Error } from "./client";

/** 8 MB parts (S3's minimum is 5 MB; plan §8.13). */
export const R2_PART_BYTES = 8 * 1024 * 1024;
/** Parts in flight at once (plan §8.13). */
export const R2_QUEUE_SIZE = 2;

export interface StreamUploadInput {
  bucket: string;
  key: string;
  body: Readable;
  contentType: string;
  /** `Content-Disposition` stored with the object (the presigned GET may override it). */
  contentDisposition?: string;
  signal?: AbortSignal;
  partBytes?: number;
  queueSize?: number;
}

export interface StreamUploadResult {
  bytes: number;
  /** How many parts the SDK sent (1 = a single PutObject). */
  parts: number;
}

/** Uploads `body` to `bucket/key`; resolves when the object is complete. */
export async function uploadStream(client: S3Client, input: StreamUploadInput): Promise<StreamUploadResult> {
  let bytes = 0;
  // Counts in transform() (a "data" listener would switch the stream to flowing mode and drop what the SDK has not read).
  const counter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      bytes += chunk.length;
      cb(null, chunk);
    },
  });
  // A failing source fails the upload (pipe() alone would leave the PassThrough open forever).
  let sourceError: unknown = null;
  input.body.on("error", (error) => {
    sourceError = error;
    counter.destroy(error);
  });
  input.body.pipe(counter);
  const partSize = input.partBytes ?? R2_PART_BYTES;
  const upload = new Upload({
    client,
    params: {
      Bucket: input.bucket,
      Key: input.key,
      Body: counter,
      ContentType: input.contentType,
      ...(input.contentDisposition ? { ContentDisposition: input.contentDisposition } : {}),
    },
    partSize,
    queueSize: input.queueSize ?? R2_QUEUE_SIZE,
    leavePartsOnError: false,
  });
  let parts = 0;
  upload.on("httpUploadProgress", (p) => {
    if (typeof p.part === "number") parts = Math.max(parts, p.part);
  });
  const onAbort = () => void upload.abort().catch(() => undefined);
  input.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    await upload.done();
  } catch (error) {
    input.body.unpipe(counter);
    if (!input.body.destroyed) input.body.destroy();
    const status = (error as { $metadata?: { httpStatusCode?: unknown } } | null)?.$metadata?.httpStatusCode;
    if (input.signal?.aborted) throw error;
    // The source failed (a database read inside the archive): that error, not an R2 one.
    if (sourceError) throw sourceError;
    throw new R2Error("upload", typeof status === "number" ? status : null, error);
  } finally {
    input.signal?.removeEventListener("abort", onAbort);
  }
  return { bytes, parts: Math.max(parts, 1) };
}
