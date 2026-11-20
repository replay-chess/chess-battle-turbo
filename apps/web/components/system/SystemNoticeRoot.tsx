"use client";

// SystemNoticeRoot (phase-11 plan §4 S20, §5.1 "503 routing", §5.2 S20 "scheduled banner", §7.5 `system:notice`;
// owner WP-F), mounted once in the `(app)` layout (every `(app)` page, shell or immersive): keeps `qk.system.notice()`
// current (lib/system/useSystemNotice.ts `useSystemNoticeSync`: the GET on mount and on `visibilitychange` ≥ 5 min,
// the socket's `system:notice`, a refetch on every socket connect). It renders nothing: the banner lives in the
// shell's banner slot (components/shell/ShellBanners.tsx → MaintenanceBanner), and a 503 `maintenance` answer writes
// the same cache entry through reactToApiError().
import { useSystemNoticeSync } from "@/lib/system/useSystemNotice";

export function SystemNoticeRoot() {
  useSystemNoticeSync();
  return null;
}
