/**
 * The object store of the content backfills (phase-08 plan 6.4 B4/B12, 6.5; interface-check §7.3). Injectable:
 *   - `--store=dir:<path>` → a directory store (a local stand-in for the media bucket: every key is a file under
 *     <path>, with a `.meta.json` sidecar holding its content type and cache control). Stage A uses only this;
 *   - `--store=r2` → the real Cloudflare R2 bucket through the S3 API (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID,
 *     R2_SECRET_ACCESS_KEY, R2_BUCKET from the shell), public URLs under NEXT_PUBLIC_MEDIA_URL. Stage B only.
 * Keys never start with "/" and never contain "..".
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { SeedGuardError } from "@repo/db/seed-guards";

export interface PutOptions {
  contentType: string;
  cacheControl: string;
}

export interface ObjectStore {
  /** "dir" or "r2" (printed; never a credential). */
  readonly kind: "dir" | "r2";
  put(key: string, body: Uint8Array, opts: PutOptions): Promise<void>;
  /** The object's bytes, or null when it does not exist. */
  get(key: string): Promise<Uint8Array | null>;
  /** The object's size and content type, or null. */
  head(key: string): Promise<{ size: number; contentType: string | null } | null>;
  /** The public URL a page renders (media host + key). */
  publicUrl(key: string): string;
}

export const IMMUTABLE_CACHE = "public, max-age=31536000, immutable";

export function sha256Hex(body: Uint8Array | string): string {
  return createHash("sha256").update(body).digest("hex");
}

export function assertKey(key: string): string {
  if (key === "" || key.startsWith("/") || key.split("/").some((p) => p === ".." || p === "." || p === "")) {
    throw new SeedGuardError(`bad object key "${key}"`);
  }
  return key;
}

/** A directory stand-in for the bucket. `publicBase` is the media host the URLs carry (default NEXT_PUBLIC_MEDIA_URL). */
export function dirStore(root: string, publicBase: string): ObjectStore {
  const base = publicBase.replace(/\/+$/, "");
  const file = (key: string) => path.join(root, assertKey(key));
  return {
    kind: "dir",
    async put(key, body, opts) {
      const f = file(key);
      await mkdir(path.dirname(f), { recursive: true });
      await writeFile(f, body);
      await writeFile(`${f}.meta.json`, JSON.stringify({ contentType: opts.contentType, cacheControl: opts.cacheControl }));
    },
    async get(key) {
      try {
        return new Uint8Array(await readFile(file(key)));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw err;
      }
    },
    async head(key) {
      try {
        const s = await stat(file(key));
        let contentType: string | null = null;
        try {
          contentType = (JSON.parse(await readFile(`${file(key)}.meta.json`, "utf8")) as { contentType?: string }).contentType ?? null;
        } catch {
          contentType = null;
        }
        return { size: s.size, contentType };
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw err;
      }
    },
    publicUrl: (key) => `${base}/${assertKey(key)}`,
  };
}

function requireEnv(env: Readonly<Record<string, string | undefined>>, name: string): string {
  const v = env[name]?.trim();
  if (!v) throw new SeedGuardError(`${name} is not set (needed for --store=r2)`);
  return v;
}

/** The real bucket (S3 API). Stage B only: stage A never constructs it. */
export async function r2Store(env: Readonly<Record<string, string | undefined>> = process.env): Promise<ObjectStore> {
  const { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } = await import("@aws-sdk/client-s3");
  const bucket = requireEnv(env, "R2_BUCKET");
  const base = requireEnv(env, "NEXT_PUBLIC_MEDIA_URL").replace(/\/+$/, "");
  const client = new S3Client({
    region: "auto",
    endpoint: `https://${requireEnv(env, "R2_ACCOUNT_ID")}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: requireEnv(env, "R2_ACCESS_KEY_ID"), secretAccessKey: requireEnv(env, "R2_SECRET_ACCESS_KEY") },
    requestChecksumCalculation: "WHEN_REQUIRED",
  });
  const missing = (err: unknown) => {
    const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
    return e.name === "NoSuchKey" || e.name === "NotFound" || e.$metadata?.httpStatusCode === 404;
  };
  return {
    kind: "r2",
    async put(key, body, opts) {
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: assertKey(key), Body: body, ContentType: opts.contentType, CacheControl: opts.cacheControl }));
    },
    async get(key) {
      try {
        const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: assertKey(key) }));
        return res.Body ? new Uint8Array(await res.Body.transformToByteArray()) : null;
      } catch (err) {
        if (missing(err)) return null;
        throw err;
      }
    },
    async head(key) {
      try {
        const res = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: assertKey(key) }));
        return { size: Number(res.ContentLength ?? 0), contentType: res.ContentType ?? null };
      } catch (err) {
        if (missing(err)) return null;
        throw err;
      }
    },
    publicUrl: (key) => `${base}/${assertKey(key)}`,
  };
}

/**
 * `--store=dir:<path>` or `--store=r2`. A missing option is refused (a script never picks the real bucket by
 * default). `publicBase` for the directory store: NEXT_PUBLIC_MEDIA_URL, else "http://media.invalid".
 */
export async function storeFromOption(opt: string | undefined, env: Readonly<Record<string, string | undefined>> = process.env): Promise<ObjectStore> {
  if (!opt) throw new SeedGuardError("pass --store=dir:<path> (local stand-in) or --store=r2 (the real bucket, stage B)");
  if (opt.startsWith("dir:")) {
    const root = opt.slice(4);
    if (!root) throw new SeedGuardError("--store=dir: needs a path");
    return dirStore(path.resolve(root), env.NEXT_PUBLIC_MEDIA_URL?.trim() || "http://media.invalid");
  }
  if (opt === "r2") return r2Store(env);
  throw new SeedGuardError(`unknown --store=${opt} (dir:<path> or r2)`);
}
