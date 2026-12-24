// ADM-9 and ADM-7's portrait check (phase-12 plan §7.3, §11.3 "Uploads", §7.9). Legend portraits go to the public media
// bucket (`R2_BUCKET`, the one P10's avatars use) under `legends/<legendRef>/<uuid>.<ext>`, through P10's
// `lib/r2/presign.ts` (aws4fetch, SigV4 query-signed PUT whose signature covers `content-type` and `content-length`,
// 300 s). The client has already squared, grayscaled and resized the image to a 512 px JPEG; the server never
// processes images. Locally the R2 endpoint is P10's S3-compatible fake (`R2_ENDPOINT`, test hooks only): never real R2.
import "server-only";
import { randomUUID } from "node:crypto";
import { PORTRAIT_MAX_BYTES, UPLOAD_TICKET_TTL_SEC, type UploadRequest, type UploadTicket } from "@repo/contracts/http/admin";
import { ApiError } from "@/lib/api/api-error";
import { p10WebEnv, type R2Settings } from "@/lib/p10/env.server";
import { headObject, presignPut } from "@/lib/r2/presign";

export type PortraitStorage = { r2: R2Settings & { bucket: string }; mediaUrl: string };

const EXT: Record<UploadRequest["contentType"], string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const KEY_RE = /^legends\/c[a-z0-9]{20,31}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/;

/** The media bucket and its public base, or 503 `not_configured` (no R2 token on this deployment). */
export function portraitStorage(env: Readonly<Record<string, string | undefined>> = process.env): PortraitStorage {
  const settings = p10WebEnv(env);
  if (!settings.r2 || !settings.r2.bucket || !settings.mediaUrl) {
    throw new ApiError("not_configured", { message: "Portrait uploads are not available right now." });
  }
  return { r2: { ...settings.r2, bucket: settings.r2.bucket }, mediaUrl: settings.mediaUrl };
}

/** fix-r16 item 4: whether this deployment can take a portrait upload (the admin page disables the button otherwise). */
export function portraitUploadsConfigured(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  try {
    portraitStorage(env);
    return true;
  } catch {
    return false;
  }
}

/** `legends/<legendRef>/<uuid>.<ext>`. */
export function portraitKeyFor(legendRef: string, contentType: UploadRequest["contentType"], uuid: string = randomUUID()): string {
  return `legends/${legendRef}/${uuid}.${EXT[contentType]}`;
}

/** The URL prefix a legend's portraits must sit under. */
export function portraitPrefix(mediaUrl: string, legendRef: string): string {
  return `${mediaUrl.replace(/\/+$/, "")}/legends/${legendRef}/`;
}

/** ADM-9: one presigned PUT for a legend that exists (the caller checked it). */
export async function createPortraitUpload(body: UploadRequest, now: Date, storage: PortraitStorage = portraitStorage()): Promise<UploadTicket> {
  const key = portraitKeyFor(body.legendRef, body.contentType);
  const put = await presignPut(storage.r2, {
    bucket: storage.r2.bucket,
    key,
    contentType: body.contentType,
    bytes: body.bytes,
    expiresSec: UPLOAD_TICKET_TTL_SEC,
    now,
  });
  return {
    uploadUrl: put.url,
    publicUrl: `${storage.mediaUrl.replace(/\/+$/, "")}/${key}`,
    headers: { "content-type": put.headers["content-type"]!, "content-length": put.headers["content-length"]! },
    expiresAt: put.expiresAt.toISOString(),
  };
}

const portraitError = (message: string) => new ApiError("validation_failed", { fields: { profilePhotoUrl: message } });

/**
 * ADM-7: a new portrait URL must lie under the legend's prefix on the media host, and the object must exist, be at
 * most 2 MB and an image (HEAD). Returns the object key.
 */
export async function verifyPortraitObject(url: string, legendRef: string, storage: PortraitStorage = portraitStorage()): Promise<string> {
  const prefix = portraitPrefix(storage.mediaUrl, legendRef);
  if (!url.startsWith(prefix)) throw portraitError("Upload the portrait again: it is not this legend's file.");
  const key = url.slice(storage.mediaUrl.replace(/\/+$/, "").length + 1);
  if (!KEY_RE.test(key)) throw portraitError("Upload the portrait again: it is not this legend's file.");
  const head = await headObject(storage.r2, storage.r2.bucket, key);
  if (!head.exists) throw portraitError("Upload the portrait again: the file did not arrive.");
  const type = (head.contentType ?? "").split(";")[0]!.trim().toLowerCase();
  if (head.bytes > PORTRAIT_MAX_BYTES || !type.startsWith("image/")) throw portraitError("Use a JPG, PNG or WebP image under 2 MB.");
  return key;
}
