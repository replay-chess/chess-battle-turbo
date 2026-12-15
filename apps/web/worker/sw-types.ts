// The few service-worker globals the worker modules use (phase-11 plan §7.6). The web app compiles with the DOM lib,
// whose `self` is a Window; these are the WebWorker-lib shapes we touch, written out so the worker files type-check
// in the same tsconfig and the pure cores stay testable under node (tests pass plain objects of these shapes).

/** Cache Storage, the subset the worker uses (node tests use an in-memory fake). */
export interface CacheLike {
  match(request: RequestInfo | URL, options?: CacheQueryOptions): Promise<Response | undefined>;
  put(request: RequestInfo | URL, response: Response): Promise<void>;
  delete(request: RequestInfo | URL, options?: CacheQueryOptions): Promise<boolean>;
}

export interface CachesLike {
  open(name: string): Promise<CacheLike>;
  keys(): Promise<string[]>;
  delete(name: string): Promise<boolean>;
  match(request: RequestInfo | URL, options?: MultiCacheQueryOptions): Promise<Response | undefined>;
}

/** `self.cookieStore` (Chromium service workers); absent elsewhere. */
export interface CookieStoreLike {
  getAll(): Promise<{ name: string; value: string }[]>;
}

export interface ExtendableEventLike {
  waitUntil(p: Promise<unknown>): void;
}

export interface FetchEventLike extends ExtendableEventLike {
  request: Request;
  respondWith(r: Response | Promise<Response>): void;
  /** Keeps Workbox's later fetch listener from answering the same request again. */
  stopImmediatePropagation(): void;
}

export interface MessageEventLike extends ExtendableEventLike {
  data: unknown;
}

export interface SyncEventLike extends ExtendableEventLike {
  tag: string;
}

export interface WindowClientLike {
  url: string;
  postMessage(message: unknown): void;
  navigate?(url: string): Promise<unknown>;
}

export interface ClientsLike {
  matchAll(options?: { type?: "window" | "all"; includeUncontrolled?: boolean }): Promise<WindowClientLike[]>;
  claim(): Promise<void>;
}

export interface ServiceWorkerScopeLike {
  location: { origin: string };
  caches: CachesLike;
  clients: ClientsLike;
  registration: { unregister(): Promise<boolean> };
  cookieStore?: CookieStoreLike;
  skipWaiting(): Promise<void>;
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  addEventListener(type: "fetch", fn: (e: FetchEventLike) => void): void;
  addEventListener(type: "message", fn: (e: MessageEventLike) => void): void;
  addEventListener(type: "sync", fn: (e: SyncEventLike) => void): void;
  addEventListener(type: "install" | "activate", fn: (e: ExtendableEventLike) => void): void;
}

/**
 * The service-worker global when this module runs inside a worker, else null (node tests, a page, the server
 * bundle). A module installs its listeners only when this is not null, so importing it elsewhere has no effect.
 */
export function serviceWorkerScope(): ServiceWorkerScopeLike | null {
  const g = globalThis as unknown as { ServiceWorkerGlobalScope?: new () => unknown };
  if (typeof g.ServiceWorkerGlobalScope !== "function") return null;
  return globalThis instanceof g.ServiceWorkerGlobalScope ? (globalThis as unknown as ServiceWorkerScopeLike) : null;
}

/**
 * The message shapes the pages post (lib/pwa/sw-user.ts, lib/auth/sign-out.ts, lib/pwa/useUpdate.ts,
 * lib/pwa/take-over.ts).
 */
export type WorkerMessage =
  | { type: "SET_USER"; ref: string | null }
  | { type: "PURGE_USER" }
  | { type: "SKIP_WAITING" }
  | { type: "TAKE_OVER_IF_SAFE" };

export function isWorkerMessage(data: unknown): data is WorkerMessage {
  if (!data || typeof data !== "object") return false;
  const m = data as { type?: unknown; ref?: unknown };
  if (m.type === "SET_USER") return m.ref === null || (typeof m.ref === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(m.ref));
  return m.type === "PURGE_USER" || m.type === "SKIP_WAITING" || m.type === "TAKE_OVER_IF_SAFE";
}
