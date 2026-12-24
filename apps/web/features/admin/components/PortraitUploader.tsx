"use client";
// [Replace Portrait] (phase-12 plan §4.12 "Portrait flow", §11.3 "Uploads"; board V4AdminLegends): pick a file → the
// client checks the type (jpeg/png/webp) and size (≤ 8 MB) before decoding, then width and height ≥ 512 and a square
// within 2 % → canvas: centre-crop to a square, resize to 512×512, grayscale, encode JPEG q 0.85 → ADM-9 presign →
// PUT to R2 (the presigned URL; `content-type` and the exact length are part of the signature) with a progress bar →
// `onUploaded(publicUrl)`. The server never processes images. Wrong image: "Use a square image at least 512 px wide."
// 429: "Too many uploads. Try again in {mm:ss}."
import { useRef, useState } from "react";
import { Upload } from "lucide-react";
import { PORTRAIT_SQUARE_TOLERANCE, type UploadTicket } from "@repo/contracts/http/admin";
import { Button } from "@/components/ui/button";
import { ProgressBar } from "@/components/ui/progress";
import { ApiError, adminFetch } from "../admin-api";

export const PORTRAIT_SIDE = 512;
export const PORTRAIT_QUALITY = 0.85;
export const PICK_MAX_BYTES = 8 * 1024 * 1024;
export const WRONG_IMAGE = "Use a square image at least 512 px wide.";
const TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

/** The client-side checks before any processing (null = fine). */
export function pickIssue(file: { type: string; size: number }): string | null {
  if (!TYPES.has(file.type)) return "Use a JPG, PNG or WebP image.";
  if (file.size > PICK_MAX_BYTES) return "Use an image under 8 MB.";
  return null;
}

/** ≥ 512 px on both sides and square within 2 % (the server's `UploadRequest` refinement). */
export function dimensionIssue(width: number, height: number): string | null {
  if (width < PORTRAIT_SIDE || height < PORTRAIT_SIDE) return WRONG_IMAGE;
  if (Math.abs(width - height) / width > PORTRAIT_SQUARE_TOLERANCE) return WRONG_IMAGE;
  return null;
}

export function mmss(totalSec: number): string {
  const s = Math.max(0, Math.round(totalSec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Centre square → 512×512 grayscale JPEG (q 0.85). */
async function processImage(bitmap: ImageBitmap): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = PORTRAIT_SIDE;
  canvas.height = PORTRAIT_SIDE;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no 2d context");
  const side = Math.min(bitmap.width, bitmap.height);
  const sx = (bitmap.width - side) / 2;
  const sy = (bitmap.height - side) / 2;
  ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, PORTRAIT_SIDE, PORTRAIT_SIDE);
  // Grayscale by luminance (ctx.filter is missing in Safari before 18).
  const img = ctx.getImageData(0, 0, PORTRAIT_SIDE, PORTRAIT_SIDE);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const y = Math.round(0.2126 * d[i]! + 0.7152 * d[i + 1]! + 0.0722 * d[i + 2]!);
    d[i] = y;
    d[i + 1] = y;
    d[i + 2] = y;
  }
  ctx.putImageData(img, 0, 0);
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("encode failed"))), "image/jpeg", PORTRAIT_QUALITY),
  );
}

function put(ticket: UploadTicket, blob: Blob, onProgress: (pct: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", ticket.uploadUrl);
    xhr.setRequestHeader("content-type", ticket.headers["content-type"]);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`upload ${xhr.status}`)));
    xhr.onerror = () => reject(new Error("upload network"));
    xhr.send(blob);
  });
}

export const UPLOADS_UNAVAILABLE = "Portrait uploads are not available right now.";

export type PortraitUploaderProps = {
  legendRef: string;
  disabled?: boolean;
  /** fix-r16 item 4: false when the deployment has no portrait storage: the button is disabled with the reason. */
  available?: boolean;
  onPreview: (objectUrl: string) => void;
  onUploaded: (publicUrl: string) => void;
  onError: (message: string) => void;
};

export function PortraitUploader({ legendRef, disabled, available = true, onPreview, onUploaded, onError }: PortraitUploaderProps) {
  const input = useRef<HTMLInputElement | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  // A 503 `not_configured` answer turns the button off too (the page's flag was read before storage went away).
  const [refused, setRefused] = useState(false);
  const unavailable = !available || refused;

  const onPick = async (file: File | undefined) => {
    if (!file) return;
    const early = pickIssue(file);
    if (early) return onError(early);
    let bitmap: ImageBitmap;
    try {
      bitmap = await createImageBitmap(file);
    } catch {
      return onError(WRONG_IMAGE);
    }
    const dims = dimensionIssue(bitmap.width, bitmap.height);
    if (dims) {
      bitmap.close();
      return onError(dims);
    }
    try {
      const blob = await processImage(bitmap);
      bitmap.close();
      onPreview(URL.createObjectURL(blob));
      setProgress(0);
      const ticket = await adminFetch<UploadTicket>("/api/admin/uploads", {
        method: "POST",
        body: { kind: "legend-portrait", legendRef, contentType: "image/jpeg", bytes: blob.size, width: PORTRAIT_SIDE, height: PORTRAIT_SIDE },
      });
      await put(ticket.data, blob, setProgress);
      onUploaded(ticket.data.publicUrl);
    } catch (err) {
      if (err instanceof ApiError && err.code === "rate_limited") onError(`Too many uploads. Try again in ${mmss(err.retryAfterSec ?? 60)}.`);
      else if (err instanceof ApiError && err.code === "not_configured") {
        // fix-r16 item 4: the server's reason, not "Try again" (trying again cannot work).
        setRefused(true);
        onError(UPLOADS_UNAVAILABLE);
      }
      else if (err instanceof ApiError && err.fields?.width) onError(err.fields.width);
      else onError("The portrait did not upload. Try again.");
    } finally {
      setProgress(null);
      if (input.current) input.current.value = "";
    }
  };

  return (
    <div className="flex flex-col gap-1.5">
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        data-testid="portrait-file"
        onChange={(e) => void onPick(e.target.files?.[0])}
      />
      <Button
        variant="secondary"
        disabled={disabled || unavailable || progress !== null}
        aria-describedby={unavailable ? `${legendRef}-portrait-off` : undefined}
        onClick={() => input.current?.click()}
        iconStart={<Upload aria-hidden className="size-4" />}
      >
        Replace Portrait
      </Button>
      {progress !== null ? <ProgressBar value={progress} max={100} label="Uploading the portrait" valueText={`${progress} %`} size="thin" /> : null}
      {unavailable ? (
        <span id={`${legendRef}-portrait-off`} className="text-xs text-cb-text-soft" data-testid="portrait-unavailable">
          {UPLOADS_UNAVAILABLE}
        </span>
      ) : (
        <span className="text-xs text-cb-text-soft">Grayscale, square, at least 512 px</span>
      )}
    </div>
  );
}
