// Worker → web internal calls (phase-10 plan §7.1 INT-P1…P3, CT/internal/account.ts ACCOUNT_INTERNAL_PATHS): the steps
// that need a web-held secret (the payment provider key, Clerk's secret key) are web routes. The worker signs each call
// with its OWN HMAC key (kid `wk`, `signInternal` over METHOD, path and the exact body bytes); the web accepts `wk`
// only on those routes (apps/web/lib/auth/internal-worker.ts). 10 s timeout; any non-2xx is a retryable failure (the
// runner's back-off), a 4xx other than 408/429 is terminal (the request itself is wrong and would fail again).
import { signInternal } from "@repo/contracts/internal/auth";
import { JobError } from "../types";
import type { AccountDeps } from "./deps";

export const WEB_CALL_TIMEOUT_MS = 10_000;

export type WebCallResult<T> = { status: number; data: T };

/** POST `path` on WEB_APP_URL with `body`, signed `wk`; returns the envelope's `data`. */
export async function callWeb<T>(deps: AccountDeps, path: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<WebCallResult<T>> {
  const base = deps.settings.webAppUrl;
  if (!base) throw new JobError("internal", "WEB_APP_URL is not set: the worker cannot reach the web's internal routes");
  if (!deps.keys || !deps.keys.keys.has("wk")) throw new JobError("internal", "INTERNAL_API_SECRET has no `wk` key to sign the web call");
  const text = JSON.stringify(body);
  const headers = signInternal({ keys: deps.keys, kid: "wk", method: "POST", path, body: text, nowMs: Date.now() });
  const timeout = AbortSignal.timeout(WEB_CALL_TIMEOUT_MS);
  const res = await (deps.fetchImpl ?? fetch)(`${base}${path}`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: text,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  const raw = await res.text();
  if (!res.ok) {
    const terminal = res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
    throw new JobError("internal", `web ${path} answered ${res.status}`, { terminal });
  }
  let parsed: unknown = null;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    throw new JobError("internal", `web ${path} answered a body that is not JSON`);
  }
  const data = parsed && typeof parsed === "object" && "data" in parsed ? (parsed as { data: T }).data : (parsed as T);
  return { status: res.status, data };
}
