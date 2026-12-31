// Asks a waiting service worker to check again whether it may take over (fix-r4, staging 2026-12-15 finding 6;
// worker/update.ts rule 2). The worker decides: it takes over only when every open window is a public, auth or
// system page, so a page of the app shell asking changes nothing while it is open.
//
// When: once the page has registered the worker (every page load), whenever a new worker finishes installing while
// the page is open, when the page becomes visible again (another tab may have closed meanwhile), and every
// TAKE_OVER_POLL_MS while it is visible. Each ask is one postMessage, and only when a worker is waiting.
// Only on NEXT_PUBLIC_PWA_V3 builds (today's worker skips waiting at install and ignores messages).

export const TAKE_OVER_MESSAGE = { type: "TAKE_OVER_IF_SAFE" } as const;
export const TAKE_OVER_POLL_MS = 30_000;

type WorkerLike = {
  state: string;
  postMessage(message: unknown): void;
  addEventListener?(type: "statechange", fn: () => void): void;
  removeEventListener?(type: "statechange", fn: () => void): void;
};
export type RegistrationLike = {
  waiting: WorkerLike | null;
  installing: WorkerLike | null;
  addEventListener(type: "updatefound", fn: () => void): void;
  removeEventListener(type: "updatefound", fn: () => void): void;
};

/** Posts the check to the waiting worker, if there is one; returns whether it asked. Never throws. */
export function askWaitingWorker(reg: Pick<RegistrationLike, "waiting"> | null | undefined): boolean {
  const waiting = reg?.waiting;
  if (!waiting) return false;
  try {
    waiting.postMessage(TAKE_OVER_MESSAGE);
    return true;
  } catch {
    // A worker that is being replaced can refuse a message; the next ask goes to its successor.
    return false;
  }
}

export type TakeOverEnv = {
  registration(): Promise<RegistrationLike | null | undefined>;
  visible(): boolean;
  onVisible(fn: () => void): () => void;
  every(ms: number, fn: () => void): () => void;
};

/** Starts the asks for this page; the returned function stops them. */
export function watchWaitingWorker(env: TakeOverEnv, pollMs: number = TAKE_OVER_POLL_MS): () => void {
  let stopped = false;
  let reg: RegistrationLike | null = null;
  const ask = () => {
    if (stopped) return;
    void env.registration().then(
      (r) => {
        if (stopped || !r) return;
        if (r !== reg) {
          reg?.removeEventListener("updatefound", onUpdateFound);
          reg = r;
          r.addEventListener("updatefound", onUpdateFound);
        }
        askWaitingWorker(r);
      },
      () => undefined,
    );
  };
  // A worker that finishes installing while this page is open: ask once it is waiting.
  const onUpdateFound = () => {
    const installing = reg?.installing;
    if (!installing) return;
    const onState = () => {
      if (installing.state !== "installing") {
        installing.removeEventListener?.("statechange", onState);
        if (installing.state === "installed") ask();
      }
    };
    installing.addEventListener?.("statechange", onState);
  };
  ask();
  const stopVisible = env.onVisible(ask);
  const stopTimer = env.every(pollMs, () => {
    if (env.visible()) ask();
  });
  return () => {
    stopped = true;
    stopVisible();
    stopTimer();
    reg?.removeEventListener("updatefound", onUpdateFound);
  };
}

/** The browser wiring (lib/pwa/registerServiceWorker.ts calls it once the page registered the worker). */
export function startTakeOverAsks(): () => void {
  if (typeof window === "undefined" || typeof navigator === "undefined" || !("serviceWorker" in navigator)) return () => {};
  return watchWaitingWorker({
    registration: () => navigator.serviceWorker.getRegistration("/") as Promise<RegistrationLike | undefined>,
    visible: () => document.visibilityState === "visible",
    onVisible: (fn) => {
      const h = () => {
        if (document.visibilityState === "visible") fn();
      };
      document.addEventListener("visibilitychange", h);
      return () => document.removeEventListener("visibilitychange", h);
    },
    every: (ms, fn) => {
      const t = setInterval(fn, ms);
      return () => clearInterval(t);
    },
  });
}
