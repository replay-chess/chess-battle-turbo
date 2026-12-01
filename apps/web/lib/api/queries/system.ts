// The maintenance notice query (phase-11 plan §5.1, §5.2 S20 "scheduled banner", §7.5; owner WP-F):
// `qk.system.notice()` → GET /api/system/notice (CDN-cached, s-maxage 30). Written three ways besides its own fetch:
// the socket's `system:notice` (setQueryData), a `503 maintenance` answer's `details.notice` (lib/api/errors.ts
// reactToApiError) and this query on mount / `visibilitychange` (≥ 5 min) / every socket `connect` (SystemNoticeRoot).
// No polling (CDL D10). The schema check runs outside production only (AP-12).
import type { NoticeResponse } from "@repo/contracts/http/system";
import { NoticeResponse as NoticeResponseSchema } from "@repo/contracts/http/system";
import { queryOptions } from "@tanstack/react-query";
import { NOTICE_PATH, NOTICE_REFRESH_MIN_MS, type SystemNoticeV1 } from "@/lib/system/notice";
import { api } from "../client";
import { qk } from "../keys";

export async function fetchSystemNotice(signal?: AbortSignal): Promise<SystemNoticeV1 | null> {
  // devSchema written inline (lib/api/schema.ts): only then does webpack drop the schema, and zod, from production chunks.
  const schema = process.env.NODE_ENV === "production" ? undefined : NoticeResponseSchema;
  const { data } = await api(NOTICE_PATH, { schema, signal });
  return (data as NoticeResponse | null)?.notice ?? null;
}

export function systemNoticeQuery() {
  return queryOptions({
    queryKey: qk.system.notice(),
    queryFn: ({ signal }): Promise<SystemNoticeV1 | null> => fetchSystemNotice(signal),
    staleTime: NOTICE_REFRESH_MIN_MS,
    gcTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
    meta: { object: "maintenance notice", errorUi: "inline" },
  });
}
