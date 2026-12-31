// Avatar upload in the browser (phase-10 plan §5.2 "Avatar", D11): check type and size, decode with
// `createImageBitmap`, cover-crop to 256×256 on a canvas, encode WebP 0.86 (JPEG when the browser cannot encode WebP),
// then ME-8 for a presigned PUT whose signature covers the exact type and byte count, and an XHR PUT with progress.
// No image library (canvas only); the original file never leaves the device.
import type { AvatarUploadData } from "@repo/contracts/http/profile";
import { AVATAR_SIZE_PX, MSG, avatarTooLargeMessage, checkAvatarFile } from "@repo/contracts/http/profile.rules";
import { api } from "@/lib/api/client";

export class AvatarError extends Error {
  constructor(
    readonly reason: "type" | "too_large" | "decode" | "network",
    message: string,
  ) {
    super(message);
    this.name = "AvatarError";
  }
}

/** The pre-upload check of the picked file (the server checks again). */
export function checkPicked(file: Pick<File, "type" | "size">): AvatarError | null {
  const problem = checkAvatarFile(file.type, file.size);
  if (problem === "type") return new AvatarError("type", MSG.avatarType);
  if (problem === "too_large") return new AvatarError("too_large", avatarTooLargeMessage(file.size));
  return null;
}

/** The centred square of a w × h image (cover crop). */
export function coverCrop(w: number, h: number): { sx: number; sy: number; side: number } {
  const side = Math.min(w, h);
  return { sx: Math.floor((w - side) / 2), sy: Math.floor((h - side) / 2), side };
}

/** 256×256 WebP (or JPEG) of the picked image. HEIC and other undecodable files → AvatarError("decode"). */
export async function resizeAvatar(file: Blob): Promise<Blob> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new AvatarError("decode", MSG.avatarType);
  }
  const { sx, sy, side } = coverCrop(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = AVATAR_SIZE_PX;
  canvas.height = AVATAR_SIZE_PX;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new AvatarError("decode", MSG.avatarType);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, AVATAR_SIZE_PX, AVATAR_SIZE_PX);
  bitmap.close?.();
  const encode = (type: string, quality: number) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
  const webp = await encode("image/webp", 0.86);
  if (webp && webp.type === "image/webp") return webp;
  const jpeg = await encode("image/jpeg", 0.88);
  if (!jpeg) throw new AvatarError("decode", MSG.avatarType);
  return jpeg;
}

/** Headers the browser sets itself (setting them on an XHR throws or is ignored). */
const BROWSER_HEADERS = new Set(["content-length", "host"]);

/** ME-8 then the PUT; `onProgress` gets 0..100. Resolves with the object key for ME-6b. */
export async function uploadAvatar(blob: Blob, onProgress: (pct: number) => void): Promise<{ key: string; publicUrl: string }> {
  const type = blob.type === "image/webp" || blob.type === "image/png" ? blob.type : "image/jpeg";
  let target: AvatarUploadData;
  try {
    target = (await api("/api/me/avatar/upload-url", { method: "POST", body: { contentType: type, bytes: blob.size } })).data as AvatarUploadData;
  } catch {
    throw new AvatarError("network", MSG.avatarNetwork);
  }
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(target.method, target.uploadUrl);
    for (const [name, value] of Object.entries(target.headers)) if (!BROWSER_HEADERS.has(name.toLowerCase())) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.min(100, Math.round((e.loaded / e.total) * 100)));
    };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new AvatarError("network", MSG.avatarNetwork)));
    xhr.onerror = () => reject(new AvatarError("network", MSG.avatarNetwork));
    xhr.send(blob);
  });
  onProgress(100);
  return { key: target.key, publicUrl: target.publicUrl };
}
