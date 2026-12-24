// Phase 11 maintenance notice endpoint (phase-11 plan §7.1 A6, §7.3 A6; D10). Handler:
// app/api/system/notice/route.ts (WP-F), logic in lib/system/notice.server.ts over getOps().
// Kept apart from P1's registry/system.ts so P1's file stays as written.
import { defineEndpoint } from "../endpoint";
import { NoticeResponse } from "../system";

export const systemNoticeEndpoints = {
  /**
   * A6. 0 statements (Edge Config through the getOps() memo, env fallback). Outside the middleware matcher; CDN 30 s
   * + 60 s SWR. The socket server reads it once at boot to restore the current notice.
   */
  notice: defineEndpoint({
    id: "system.notice",
    method: "GET",
    path: "/api/system/notice",
    auth: "public",
    class: "R1",
    cache: "public-static",
    publicStatic: { sMaxAge: 30, swr: 60, tags: ["system-notice"] },
    response: NoticeResponse,
    summary: "The current maintenance notice (or null) and the native app versions served",
  }),
} as const;
