// A router navigation made while the browser is offline waits for the connection instead of failing (fix-r14 item 1).
//
// Staging 0492a43f: on /train/bank, Weakness Profile clicked and the network gone for 4–10 s right after. Next's router
// answers a router (RSC) fetch that rejects with a full browser navigation to the URL ("Falling back to browser
// navigation"); offline, that is the browser's own "No internet" page (chrome-error://) with no worker, or the worker's
// /offline page with one, and the tab stays there after the connection returns. Now the app's router fetch, and only
// it (header `rsc: 1`, not a prefetch), is held while `navigator.onLine` is false and sent once the `online` event
// fires; one that fails because the connection went while it was in flight is sent again then. The page stays where
// it was meanwhile, with the route hairline and the shell's offline chip, and the navigation lands by the router when the
// network is back (no full load). A fetch that fails while the browser is online is untouched (the router's fallback
// and the navigation watchdog, lib/shell/nav-watch.ts, handle it). Installed by instrumentation-client.ts before the
// app hydrates; pure core for lib/shell/rsc-offline-hold.test.ts.

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/**
 * A router fetch that fails while the browser still says online (a dropped connection is often noticed seconds later,
 * and the Next fallback would then load the page into the outage) is tried again after these waits, held instead as
 * soon as the browser reports offline; only when every try failed online does the router's own fallback run.
 */
export const RSC_RETRY_DELAYS_MS: readonly number[] = [500, 1_500, 3_000];

export interface HoldEnv {
  online(): boolean;
  /** Resolves at the next `online` event (at once if online). */
  whenOnline(): Promise<void>;
  /** A pause (the offline event can trail the failure; the retries wait with it). */
  settle(ms: number): Promise<void>;
}

function headerOf(headers: HeadersInit | undefined, name: string): string | null {
  if (!headers) return null;
  try {
    return new Headers(headers).get(name);
  } catch {
    return null;
  }
}

function headersOf(input: RequestInfo | URL, init?: RequestInit): HeadersInit | undefined {
  return init?.headers ?? (typeof Request !== "undefined" && input instanceof Request ? input.headers : undefined);
}

/** True for any router (RSC) fetch, a prefetch included (`rsc: 1`). */
export function isRouterFetch(input: RequestInfo | URL, init?: RequestInit): boolean {
  return headerOf(headersOf(input, init), "rsc") === "1";
}

/** True for the router's navigation fetch (`rsc: 1`, no `next-router-prefetch`). */
export function isRouterNavigationFetch(input: RequestInfo | URL, init?: RequestInit): boolean {
  return isRouterFetch(input, init) && headerOf(headersOf(input, init), "next-router-prefetch") === null;
}

function abortError(): Error {
  try {
    return new DOMException("The operation was aborted.", "AbortError");
  } catch {
    return Object.assign(new Error("The operation was aborted."), { name: "AbortError" });
  }
}

function isAbort(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { name?: unknown }).name === "AbortError";
}

/** `p`, or an AbortError when `signal` aborts first. */
function abortable(p: Promise<void>, signal: AbortSignal | null | undefined): Promise<void> {
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      () => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      },
      (e: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

/** `fetch` with the router's navigation fetch held while offline (see the header). */
export function holdingFetch(orig: FetchLike, env: HoldEnv): FetchLike {
  return (input, init) => {
    // Every router fetch is held while offline: a click reuses the link's prefetch in flight, and a prefetch that failed
    // offline makes the navigation that reads it fall back to a full load (found in the worker-off e2e case).
    if (!isRouterFetch(input, init)) return orig(input, init);
    const navigation = isRouterNavigationFetch(input, init);
    const signal = init?.signal ?? (typeof Request !== "undefined" && input instanceof Request ? input.signal : undefined);
    const afterOnline = () => abortable(env.whenOnline(), signal).then(() => orig(input, init));
    if (!env.online()) return afterOnline();
    return orig(input, init).catch(async (first: unknown) => {
      let error = first;
      // A prefetch that fails online is not retried (nothing waits on it yet); offline it is held like the rest.
      for (const ms of navigation ? RSC_RETRY_DELAYS_MS : [0]) {
        if (isAbort(error) || signal?.aborted) throw error;
        await env.settle(ms);
        if (!env.online()) return afterOnline();
        if (!navigation) break;
        try {
          return await orig(input, init);
        } catch (e) {
          error = e;
        }
      }
      throw error;
    });
  };
}

let installed = false;

/** Wraps `window.fetch` once (instrumentation-client.ts). */
export function installRscOfflineHold(): void {
  if (installed || typeof window === "undefined" || typeof window.fetch !== "function") return;
  installed = true;
  const orig = window.fetch.bind(window);
  window.fetch = holdingFetch(orig, {
    online: () => navigator.onLine !== false,
    whenOnline: () =>
      navigator.onLine !== false
        ? Promise.resolve()
        : new Promise<void>((resolve) => window.addEventListener("online", () => resolve(), { once: true })),
    settle: (ms) => new Promise<void>((resolve) => window.setTimeout(resolve, ms)),
  }) as typeof window.fetch;
}

installRscOfflineHold();
