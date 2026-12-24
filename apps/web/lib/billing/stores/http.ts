// One request to a store's server (Apple, Google): a deadline, one JSON answer, and our provider-neutral error kinds.
// The message never carries the URL: a Google URL contains the purchase token.
import { isProductionApp } from "../app-env";
import { BillingProviderError } from "../providers/types";

/** Per request; the routes that call a store make at most a few in a row. */
export const STORE_TIMEOUT_MS = 6_000;

export type StoreFetch = (url: string, init: RequestInit) => Promise<Response>;

let testFetch: StoreFetch | null = null;

/** Test seam: answers every store request from the test (never in a production app). Returns a restore function. */
export function setStoreFetchForTests(next: StoreFetch | null): () => void {
  if (next && isProductionApp(process.env)) throw new Error("setStoreFetchForTests is refused in production");
  const previous = testFetch;
  testFetch = next;
  return () => {
    testFetch = previous;
  };
}

function kindOf(status: number): BillingProviderError["kind"] {
  if (status === 404 || status === 410) return "not_found";
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 429) return "rate_limited";
  return status >= 500 ? "unavailable" : "rejected";
}

/** The parsed JSON body (null for an empty one). Throws BillingProviderError. */
export async function storeRequest(name: string, url: string, init: RequestInit = {}, timeoutMs: number = STORE_TIMEOUT_MS): Promise<unknown> {
  let res: Response;
  let text: string;
  try {
    res = await (testFetch ?? fetch)(url, { ...init, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
    text = await res.text();
  } catch (err) {
    const timeout = /timeout|abort/i.test((err as Error | null)?.name ?? "");
    throw new BillingProviderError(`${name}: ${timeout ? "timed out" : "no answer"}`, timeout ? "timeout" : "unavailable");
  }
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      if (res.ok) throw new BillingProviderError(`${name}: not JSON`, "bad_response", res.status);
    }
  }
  if (!res.ok) {
    // Apple: {errorCode}; Google: {error: {status, errors: [{reason}]}} or {error: "invalid_grant"}. Codes only.
    const b = body as { errorCode?: unknown; error?: { status?: unknown; errors?: { reason?: unknown }[] } | string } | null;
    const g = b && typeof b === "object" ? b.error : undefined;
    const code = b?.errorCode ?? (typeof g === "string" ? g : (g?.errors?.[0]?.reason ?? g?.status));
    throw new BillingProviderError(`${name}: HTTP ${res.status}`, kindOf(res.status), res.status, code === undefined ? null : String(code).slice(0, 64));
  }
  return body;
}
