"use client";
// The admin console's fetcher (phase-12 plan §5.7, §5.8). Same envelope and error mapping as `api()` (lib/api/client.ts,
// lib/api/errors.ts `toApiError`), plus the one header `api()` has no option for: `If-Match: "<version>"` on admin
// updates (412 `precondition_failed` when stale). Never throws anything but the client `ApiError`. Admin routes only, so
// no response schema is parsed here (zod stays out of the admin chunks too; the server validates its own responses in
// test builds with ROUTE_VALIDATE_RESPONSES).
import { ApiError, toApiError } from "@/lib/api/errors";
import { BUILD_ID, buildUrl, type ApiQuery } from "@/lib/api/client";

export type AdminInit = {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  query?: ApiQuery;
  body?: unknown;
  /** The row's `version` (sent as `If-Match: "<version>"`). */
  ifMatch?: number;
  idempotencyKey?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
};

export type AdminPage<T> = { data: T; meta?: { nextCursor?: string | null; total?: number } };

export async function adminFetch<T>(path: string, init: AdminInit = {}): Promise<AdminPage<T>> {
  const method = init.method ?? "GET";
  const headers: Record<string, string> = { Accept: "application/json", "x-rc-build": BUILD_ID };
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  if (init.ifMatch !== undefined) headers["If-Match"] = `"${init.ifMatch}"`;
  if (init.idempotencyKey) headers["Idempotency-Key"] = init.idempotencyKey;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 15_000);
  const onAbort = () => controller.abort();
  init.signal?.addEventListener("abort", onAbort, { once: true });
  const route = path.split("?")[0] ?? path;
  try {
    let res: Response;
    try {
      res = await fetch(buildUrl(path, init.query), {
        method,
        headers,
        credentials: "same-origin",
        signal: controller.signal,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      });
    } catch {
      throw new ApiError({ status: 0, code: init.signal?.aborted ? "aborted" : controller.signal.aborted ? "timeout" : "network", path: route });
    }
    const requestId = res.headers.get("x-request-id") ?? undefined;
    if (res.status === 204) return { data: undefined as T };
    const text = await res.text().catch(() => "");
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!res.ok) throw toApiError(res, json, requestId);
    const body = (json ?? {}) as { data?: T; meta?: AdminPage<T>["meta"] };
    return { data: body.data as T, meta: body.meta };
  } finally {
    clearTimeout(timer);
    init.signal?.removeEventListener("abort", onAbort);
  }
}

/** The field errors of a 400/409/422 answer (`fields`), or {}. */
export function fieldErrorsOf(err: unknown): Record<string, string> {
  return err instanceof ApiError && err.fields ? err.fields : {};
}

export { ApiError };
