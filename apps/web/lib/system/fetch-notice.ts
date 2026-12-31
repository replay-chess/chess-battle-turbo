// The notice without TanStack Query (phase-11 plan §5.1 "Plain fetch helpers", S20; owner WP-F): the static
// /maintenance page has no QueryProvider (the `(system)` group), so it reads GET /api/system/notice with a direct
// `fetch`. The response is CDN-cached (s-maxage 30); the browser copy is skipped so a poll sees the CDN's answer.
// A shape check (lib/system/notice.ts `noticeOf`) instead of zod keeps the page light. Never throws.
import { NOTICE_PATH, noticeOf, type SystemNoticeV1 } from "./notice";

export type NoticeFetch = { ok: true; notice: SystemNoticeV1 | null } | { ok: false };

/** GET /api/system/notice → the notice (or null), or `{ ok: false }` on any network/HTTP/shape problem. */
export async function fetchNotice(options: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {}): Promise<NoticeFetch> {
  const doFetch = options.fetchImpl ?? fetch;
  try {
    const res = await doFetch(NOTICE_PATH, { cache: "no-store", credentials: "omit", signal: options.signal, headers: { accept: "application/json" } });
    if (!res.ok) return { ok: false };
    const body = (await res.json()) as { data?: { notice?: unknown } } | null;
    const raw = body?.data?.notice;
    if (raw === null || raw === undefined) return { ok: true, notice: null };
    const notice = noticeOf(raw);
    return notice ? { ok: true, notice } : { ok: false };
  } catch {
    return { ok: false };
  }
}
