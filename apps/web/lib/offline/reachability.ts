// What the /offline page's probe learns (phase-11 plan S19 `checking` → `back_online`; staging pass 8-9-11 M2).
//
// The page is shown because a document could not be fetched. Its probe (GET /api/health) used to count only a healthy
// envelope as "back": a 503 from a server that was busy or restarting kept a device that was plainly online on
// "You're Offline · Retrying" for 20 s and more. Any HTTP answer proves the connection: the page then offers "Reload
// this page", and the reload shows what the server really says (its error page, if it still fails). Only a fetch
// that fails (no answer, or no answer within PROBE_TIMEOUT_MS) keeps the page offline. The shared connection store
// (./useOnline.ts, the shell chip and TanStack's onlineManager) keeps its own rule.
import { healthOk, PROBE_TIMEOUT_MS } from "./onlineReducer";
import { HEALTH_URL } from "./useOnline";

/** `healthy`: the envelope says ok. `server_error`: the server answered, but not ok (a 503, an HTML page). */
export type Reachability = "healthy" | "server_error" | "unreachable";

export function reachabilityOf(status: number, body: unknown): Exclude<Reachability, "unreachable"> {
  return healthOk(status, body) ? "healthy" : "server_error";
}

export async function probeReachability(fetchImpl: typeof fetch = fetch): Promise<Reachability> {
  let res: Response;
  try {
    const signal = typeof AbortSignal !== "undefined" && "timeout" in AbortSignal ? AbortSignal.timeout(PROBE_TIMEOUT_MS) : undefined;
    res = await fetchImpl(HEALTH_URL, { cache: "no-store", credentials: "omit", signal });
  } catch {
    return "unreachable";
  }
  const body: unknown = await res.json().catch(() => null);
  return reachabilityOf(res.status, body);
}

/**
 * fix-r29: whether the offline view opened after a real failure. The service worker serves this document in place of
 * a page it could not fetch (the address stays that page's), and the browser may say it is offline. Opened at
 * `/offline` itself while the browser is online, nothing has failed yet: only a failed check makes it an offline period.
 */
export function wasOfflineAtOpen(navigatorOnline: boolean, pathname: string): boolean {
  return !navigatorOnline || pathname !== "/offline";
}
