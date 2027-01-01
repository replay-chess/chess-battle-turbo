// Stale chunks after a deploy are not a 500 (phase-11 plan §4 S17 "Not a 500", D13): Hobby has no skew protection, so
// a page opened before a deploy can ask for a chunk the new build removed. When an error boundary catches such a
// ChunkLoadError (after P1's three retries, lib/pwa/chunk-retry.ts) it makes ONE hard navigation to the same URL, which
// loads the new build; the update prompt (S23) covers the rest.
//
// Loop guards, both in sessionStorage:
// - `rc.chunk.<path>`: this path already reloaded within CHUNK_PATH_GUARD_MS → no second reload (the error UI shows);
// - `rc.update.chunkReloadAt` (lib/pwa/update-machine.ts CHUNK_RELOAD_KEY, written by useUpdate on the same
//   ChunkLoadError): the update machine reloaded within a minute → no second reload from the boundary, and vice versa
//   (the boundary writes it too).
import { isOwnChunkLoadError } from "@/lib/pwa/chunk-retry";
import { CHUNK_RELOAD_KEY, chunkReloadAllowed } from "@/lib/pwa/update-machine";

export const CHUNK_PATH_KEY_PREFIX = "rc.chunk.";
export const CHUNK_PATH_GUARD_MS = 60_000;

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

function read(s: Storage | null, key: string): string | null {
  try {
    return s?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function write(s: Storage | null, key: string, value: string): void {
  try {
    s?.setItem(key, value);
  } catch {
    // Without storage the guard is this page only.
  }
}

/**
 * Whether a boundary should hard-reload `path` for `error` now (and records it when so). Never while the browser is
 * offline (FIX-1): then the chunk failed because there is no connection, not because a deploy removed it, and a hard
 * navigation would only replace the page (an offline drill, its outbox) with the service worker's /offline fallback.
 */
export function shouldReloadForChunk(error: unknown, path: string, storage: Storage | null, now: number, online = true): boolean {
  if (!online) return false;
  if (!isOwnChunkLoadError(error)) return false; // not Clerk's UI chunks (isOwnChunkLoadError)
  const pathKey = `${CHUNK_PATH_KEY_PREFIX}${path}`;
  const last = Number(read(storage, pathKey));
  if (Number.isFinite(last) && last > 0 && now - last < CHUNK_PATH_GUARD_MS) return false;
  if (!chunkReloadAllowed(read(storage, CHUNK_RELOAD_KEY), now)) return false;
  write(storage, pathKey, String(now));
  write(storage, CHUNK_RELOAD_KEY, String(now));
  return true;
}

function sessionStore(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * For error boundaries: a ChunkLoadError on a path that has not just reloaded → one hard navigation to the same URL
 * and `true` (render nothing meanwhile); otherwise `false` (show the error page).
 */
export function recoverFromChunkError(error: unknown): boolean {
  if (typeof window === "undefined") return false;
  const { pathname, search, hash } = window.location;
  if (!shouldReloadForChunk(error, pathname, sessionStore(), Date.now(), navigator.onLine !== false)) return false;
  window.location.replace(`${pathname}${search}${hash}`);
  return true;
}
