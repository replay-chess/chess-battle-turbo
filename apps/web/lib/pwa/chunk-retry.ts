// Lazy chunks that fail to load are retried before anything gives up (CI runs 43401675366 and 43409659970).
//
// Every lazy chunk of the client (next/dynamic, React.lazy, the route chunks the App Router loads from the RSC payload)
// goes through webpack's `__webpack_require__.e`. A load can fail for reasons that pass:
// - the document is being left (a reload, a full navigation): WebKit aborts the in-flight script and webpack rejects
//   with "ChunkLoadError: Loading chunk 4654 failed", which React or the lazy loader then logs on the dying page
//   (webkit-iphone review-walkthrough, the `?m=2` reload, chunks 264 / 4654 / 7153);
// - the service worker answered 504 because its network fetch failed with nothing cached (sw: CacheFirst on
//   /_next/static), or the network blipped.
// webpack forgets a failed chunk, so asking again reloads it. `installChunkRetry()` wraps `.e` once with retries at
// 0.5 s, 1.5 s and 3 s: a transient failure recovers, and on a page being left the retry outlives the document, so no
// error is ever reported there. A chunk that is really gone (a deploy replaced it) still fails after ~5 s, as before.
//
// The route chunks the first paint needs are also `<script async>` tags in the server-rendered <head>, requested
// before any JavaScript runs. webpack's script loader (`__webpack_require__.l`) looks for a tag with the chunk's URL
// before it makes one and, if there is one, waits on that tag's load/error events. When that tag had already failed
// (cut, network error) before the App Router asked for its chunk, those events have fired: webpack waited for its
// 120 s timeout with no error to retry and no request (regression: webkit-route-chunk-dead-tag, CI 43653740138 on the
// 8 MB /openings document, whose RSC payload names the (app) layout chunk 3.4 MB in). CHUNK_SCRIPT_GUARD, inline in the
// root layout's <head>, takes such a failed tag out of the document when webpack is not attached to it (no `onerror`),
// so a later load makes a fresh tag and a fresh request; a failure webpack is attached to is webpack's rejection, which
// the retry above handles.

export const CHUNK_RETRY_DELAYS_MS = [500, 1_500, 3_000] as const;

/**
 * fix-r14 item 1: while the browser is offline a failed chunk is not a lost chunk. A route move made just before the
 * network went (its router payload arrived, its code did not) used to run out of retries in ~5 s and show "ReplayChess
 * Couldn't Load"; now a chunk that fails while `navigator.onLine` is false waits for the `online` event and is asked
 * for again then (not counted as a retry).
 */
export type OnlineGate = { online(): boolean; whenOnline(): Promise<void> };

/**
 * Inline `<head>` script (app/layout.tsx): a `/_next/static/chunks/` script whose load failed while no loader was
 * attached to it (webpack sets `onerror` when it waits on a tag) is removed, so webpack never waits on a dead tag. A
 * capture listener on `window`: element load errors do not bubble. Plain ES5, no dependencies; it runs before any app
 * module (the parser reaches it once the stylesheets above it have loaded), so it sees failures that come before
 * instrumentation-client.ts runs. chunk-retry.test.ts runs this exact text.
 */
export const CHUNK_SCRIPT_GUARD =
  'addEventListener("error",function(e){var s=e.target;if(s&&s.tagName==="SCRIPT"&&typeof s.onerror!=="function"&&' +
  '/\\/_next\\/static\\/chunks\\//.test(s.src)&&s.parentNode)s.parentNode.removeChild(s)},true);';

type EnsureChunk = ((chunkId: string | number) => Promise<unknown>) & { rcRetry?: true };

/**
 * fix-r21 B (webkit-iphone chunk-retry.spec): WebKit answers a second `<script>` for a URL whose load failed earlier in
 * the document with an immediate error and no request (route abort, a network error or a 503 alike), so a retry with
 * the same URL could never recover there; Chromium asks the network again. Each retry therefore loads the chunk under
 * a new URL, `?rc-retry=<n>` (the server ignores the query; the worker's cache key differs, so it goes to the network).
 */
export const retryUrl = (file: string, attempt: number): string => (attempt > 0 ? `${file}${file.includes("?") ? "&" : "?"}rc-retry=${attempt}` : file);

/** webpack's rejection for a chunk (JS or CSS), by name or message. Any webpack build's: see isOwnChunkLoadError. */
export function isChunkLoadError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: unknown; message?: unknown };
  return e.name === "ChunkLoadError" || (typeof e.message === "string" && /^Loading (?:CSS )?chunk \S+ failed/.test(e.message));
}

/**
 * A chunk-load error of this app's build (`/_next/…`), not of a third-party bundle that is webpack-built too. Clerk's UI
 * script loads its own chunks from Clerk's CDN and rejects with the same `ChunkLoadError` (regression:
 * webkit-clerk-chunk-reload, CI run 53052466359: WebKit cut such a load when the visitor left the page, the update
 * machine took it for a deploy and reloaded, and the reload replaced the navigation). webpack puts the chunk's URL in
 * `request` and in the message; an error that names no URL counts as ours.
 */
export function isOwnChunkLoadError(err: unknown): boolean {
  if (!isChunkLoadError(err)) return false;
  const e = err as { request?: unknown; message?: unknown };
  const url = typeof e.request === "string" && e.request ? e.request : /https?:\/\/[^\s)]+/.exec(String(e.message ?? ""))?.[0];
  return url === undefined || url.includes("/_next/");
}

/** `load` with the retries: only chunk-load errors are retried; the last one is thrown after the last delay. */
export function retryingChunkLoader(
  load: EnsureChunk,
  delays: readonly number[] = CHUNK_RETRY_DELAYS_MS,
  wait: (ms: number) => Promise<unknown> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  gate?: OnlineGate,
  /** fix-r21 B: told before every load which try it is (0 first), so the next load can use a fresh URL. */
  onAttempt?: (chunkId: string | number, attempt: number) => void,
): EnsureChunk {
  const wrapped: EnsureChunk = async (chunkId) => {
    let tries = 0;
    for (let attempt = 0; ; attempt++) {
      try {
        onAttempt?.(chunkId, tries++);
        return await load(chunkId);
      } catch (err) {
        if (gate && isChunkLoadError(err) && !gate.online()) {
          await gate.whenOnline();
          attempt--;
          continue;
        }
        const delay = delays[attempt];
        if (delay === undefined || !isChunkLoadError(err)) throw err;
        await wait(delay);
      }
    }
  };
  wrapped.rcRetry = true;
  return wrapped;
}

// webpack's runtime require in the browser bundle (a free variable webpack provides; undefined under tsx/node).
type LoadScript = (url: string, done: (event: unknown) => void, key?: string, chunkId?: string | number) => void;
declare const __webpack_require__: { e?: EnsureChunk; l?: LoadScript } | undefined;

/** Wraps the browser bundle's chunk loader once. Returns whether the retries are in place. */
export function installChunkRetry(): boolean {
  if (typeof window === "undefined" || typeof __webpack_require__ === "undefined") return false;
  const runtime = __webpack_require__;
  const ensure = runtime?.e;
  if (typeof ensure !== "function") return false;
  if (ensure.rcRetry) return true;
  // fix-r21 B: webpack's script loader (`.l(url, done, key, chunkId)`); a retry's script gets `?rc-retry=<n>` (retryUrl).
  // (Not `.u`: Next escapes the file name it returns, so a query there became part of the path.)
  const tryOf: Record<string, number> = {};
  const loadScript = runtime.l;
  if (loadScript) runtime.l = (url, done, key, chunkId) => loadScript(retryUrl(url, tryOf[chunkId ?? ""] ?? 0), done, key, chunkId);
  runtime.e = retryingChunkLoader(ensure, CHUNK_RETRY_DELAYS_MS, undefined, {
    online: () => navigator.onLine !== false,
    whenOnline: () =>
      navigator.onLine !== false
        ? Promise.resolve()
        : new Promise<void>((resolve) => window.addEventListener("online", () => resolve(), { once: true })),
  }, (chunkId, attempt) => (tryOf[chunkId] = attempt));
  return true;
}
