// The dev API with a Bearer token only: no cookies, no Origin, no Sec-Fetch-Site. What a native client sends.
import { RigError, sleep, WEB } from "./env";
import type { Session } from "./clerk";

export type ApiResult = { status: number; headers: Headers; text: string; json: any; ms: number };

export async function call(
  session: Session | null,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<ApiResult> {
  if (!path.startsWith("/")) throw new RigError(`the path must start with /, got ${path}`, 2);
  const t0 = Date.now();
  const res = await fetch(WEB + path, {
    method,
    redirect: "manual",
    headers: {
      Accept: "application/json",
      ...(session ? { Authorization: `Bearer ${await session.token()}` } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // PGN, HTML 404 pages and SSE are not JSON.
  }
  return { status: res.status, headers: res.headers, text, json, ms: Date.now() - t0 };
}

export function errorCode(r: ApiResult): string {
  const e = r.json?.error;
  const reason = typeof e === "object" && e?.details?.reason ? `/${e.details.reason}` : "";
  return typeof e === "string" ? e : e?.code ? `${e.code}${reason}` : r.text.slice(0, 120);
}

/** `call` that waits out 429 and retries reads on 5xx, then throws on anything that is not 2xx. Returns `data`. */
export async function data<T = any>(session: Session | null, method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const r = await call(session, method, path, body, headers);
    if (r.status >= 200 && r.status < 300) return (r.json?.data ?? r.json) as T;
    const wait = r.json?.error?.retryAfterSec ?? Number(r.headers.get("retry-after") ?? 0);
    if (attempt < 3 && r.status === 429 && wait <= 60) {
      await sleep((wait || 5) * 1000 + 250);
      continue;
    }
    if (attempt < 2 && method === "GET" && r.status >= 500) {
      await sleep(1000 * (attempt + 1));
      continue;
    }
    throw new RigError(`${method} ${path.split("?")[0]} answered ${r.status} ${errorCode(r)}`);
  }
}
