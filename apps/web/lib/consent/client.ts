// Plain-fetch consent calls (phase-11 plan §5.1 "Plain fetch helpers", §5.2 S21; owner WP-G). The root's ConsentRoot
// has no TanStack Query (D2), so it uses these instead of `api()`. No zod: the shapes are checked by hand.
//
// - `putConsent(body)`: PUT /api/consent after the cookie was written client-side. PUT is idempotent (last write
//   wins), so a network error, a 5xx or a 429 is retried twice (after 1 s, then 4 s). When the device is offline or
//   every attempt failed on the network, the body waits in localStorage and is sent once on the next `online` event
//   (or the next page load). Failures are silent for the visitor (the cookie already holds the choice) and leave a
//   Sentry breadcrumb.
// - `fetchStoredConsent()`: GET /api/consent, only for a signed-in visitor without the cookie (a new device); it gives
//   up after 1.5 s so the bar is never held longer.
import { withSentry } from "@/lib/sentry/lazy";

export const CONSENT_PATH = "/api/consent";
export const PUT_RETRY_DELAYS_MS = [1_000, 4_000] as const;
export const GET_TIMEOUT_MS = 1_500;
export const PENDING_KEY = "rc-consent-pending";

export type ConsentPutBody = {
  v: 1;
  analytics: boolean;
  replay: boolean;
  marketing: boolean;
  method: "accept_all" | "reject" | "save";
  source: "banner" | "settings";
  anonId?: string;
};

/** The stored document (ConsentV1). */
export type StoredConsent = {
  v: 1;
  analytics: boolean;
  replay: boolean;
  marketing: boolean;
  at: string;
  source: "banner" | "settings" | "app";
};

export type ClientDeps = {
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  online: () => boolean;
  storage: () => Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  onOnline: (fn: () => void) => void;
  breadcrumb: (message: string) => void;
};

const defaultDeps: ClientDeps = {
  fetch: (...args) => fetch(...args),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  online: () => (typeof navigator === "undefined" ? true : navigator.onLine !== false),
  storage: () => {
    try {
      return typeof window === "undefined" ? null : window.localStorage;
    } catch {
      return null;
    }
  },
  onOnline: (fn) => {
    if (typeof window !== "undefined") window.addEventListener("online", fn, { once: true });
  },
  breadcrumb: (message) =>
    withSentry((s) => s.addBreadcrumb({ category: "consent", message, level: "info" })),
};

function isStored(v: unknown): v is StoredConsent {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return (
    o.v === 1 &&
    typeof o.analytics === "boolean" &&
    typeof o.replay === "boolean" &&
    typeof o.marketing === "boolean" &&
    typeof o.at === "string" &&
    (o.source === "banner" || o.source === "settings" || o.source === "app")
  );
}

/** `{ data: { consent } }` → the document or null. */
export function consentOfResponse(json: unknown): StoredConsent | null {
  const consent = (json as { data?: { consent?: unknown } } | null)?.data?.consent;
  return isStored(consent) ? consent : null;
}

type Outcome = { ok: true; consent: StoredConsent | null } | { ok: false; retry: boolean; network: boolean };

async function putOnce(body: ConsentPutBody, deps: ClientDeps): Promise<Outcome> {
  try {
    const res = await deps.fetch(CONSENT_PATH, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(body),
      // A choice is often followed at once by a navigation (the bar on a page the visitor leaves, the account sync right
      // before a sign-in's redirect): the request must outlive the page (review round 3: an aborted PUT lost the sync).
      keepalive: true,
    });
    if (res.ok) return { ok: true, consent: consentOfResponse(await res.json().catch(() => null)) };
    return { ok: false, retry: res.status >= 500 || res.status === 429, network: false };
  } catch {
    return { ok: false, retry: true, network: true };
  }
}

function savePending(body: ConsentPutBody, deps: ClientDeps): void {
  try {
    deps.storage()?.setItem(PENDING_KEY, JSON.stringify(body));
  } catch {
    // Storage full or blocked: the cookie still holds the choice.
  }
  deps.onOnline(() => void flushPendingConsent(deps));
}

/** PUT with two retries; queues the body for the next `online` when the network is the problem. */
export async function putConsent(body: ConsentPutBody, deps: ClientDeps = defaultDeps): Promise<StoredConsent | null> {
  if (!deps.online()) {
    savePending(body, deps);
    return null;
  }
  let last: Outcome = { ok: false, retry: true, network: true };
  for (let attempt = 0; attempt <= PUT_RETRY_DELAYS_MS.length; attempt++) {
    if (attempt > 0) await deps.sleep(PUT_RETRY_DELAYS_MS[attempt - 1]!);
    last = await putOnce(body, deps);
    if (last.ok) {
      try {
        deps.storage()?.removeItem(PENDING_KEY);
      } catch {
        // Storage blocked.
      }
      return last.consent;
    }
    if (!last.retry) break;
  }
  deps.breadcrumb(`consent PUT failed${!last.ok && last.network ? " (network)" : ""}`);
  if (!last.ok && last.network) savePending(body, deps);
  return null;
}

/** Sends a choice made offline (or whose PUT never got through). Called on `online` and at ConsentRoot's mount. */
export async function flushPendingConsent(deps: ClientDeps = defaultDeps): Promise<boolean> {
  let raw: string | null = null;
  try {
    raw = deps.storage()?.getItem(PENDING_KEY) ?? null;
  } catch {
    return false;
  }
  if (!raw) return false;
  let body: ConsentPutBody;
  try {
    body = JSON.parse(raw) as ConsentPutBody;
  } catch {
    deps.storage()?.removeItem(PENDING_KEY);
    return false;
  }
  if (!body || body.v !== 1) {
    deps.storage()?.removeItem(PENDING_KEY);
    return false;
  }
  if (!deps.online()) {
    deps.onOnline(() => void flushPendingConsent(deps));
    return false;
  }
  const res = await putOnce(body, deps);
  if (res.ok) {
    deps.storage()?.removeItem(PENDING_KEY);
    return true;
  }
  if (res.retry) deps.onOnline(() => void flushPendingConsent(deps));
  else deps.storage()?.removeItem(PENDING_KEY);
  return false;
}

/** GET /api/consent (signed in, no cookie): the stored choice, or null on none, an error or the 1.5 s timeout. */
/**
 * GET /api/consent telling "the account has no stored choice" (`ok`, null) apart from "the read failed" (not `ok`):
 * only the first may lead to writing this device's choice to the account (lib/consent/account-sync.ts).
 */
export async function readStoredConsent(
  deps: Pick<ClientDeps, "fetch"> = defaultDeps,
  timeoutMs: number = GET_TIMEOUT_MS,
): Promise<{ ok: boolean; consent: StoredConsent | null }> {
  const ctrl = typeof AbortController === "undefined" ? null : new AbortController();
  const timer = setTimeout(() => ctrl?.abort(), timeoutMs);
  try {
    const res = await Promise.race([
      deps.fetch(CONSENT_PATH, { method: "GET", credentials: "same-origin", signal: ctrl?.signal }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
    ]);
    if (!res || !res.ok) return { ok: false, consent: null };
    const json = await res.json().catch(() => undefined);
    if (json === undefined) return { ok: false, consent: null };
    return { ok: true, consent: consentOfResponse(json) };
  } catch {
    return { ok: false, consent: null };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchStoredConsent(
  deps: Pick<ClientDeps, "fetch"> = defaultDeps,
  timeoutMs: number = GET_TIMEOUT_MS,
): Promise<StoredConsent | null> {
  const ctrl = typeof AbortController === "undefined" ? null : new AbortController();
  const timer = setTimeout(() => ctrl?.abort(), timeoutMs);
  try {
    const res = await Promise.race([
      deps.fetch(CONSENT_PATH, { method: "GET", credentials: "same-origin", signal: ctrl?.signal }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
    ]);
    if (!res || !res.ok) return null;
    return consentOfResponse(await res.json().catch(() => null));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
