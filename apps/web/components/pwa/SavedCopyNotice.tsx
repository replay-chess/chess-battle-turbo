"use client";

// SavedCopyNotice (fix-r2, staging 2026-12-04 F3): the worker answered this page from the member's saved copy because
// the network failed (worker/pages.ts marks such a copy with `data-rc-saved-copy` on <html>). Say so, with when it was
// saved and a Reload, so a stale rating or a missing "game in progress" banner is never taken for live state. Mounted
// in the (app) layout's PWA islands (app/_p11/app-pwa.pwa-on.tsx). Renders nothing itself: one persistent toast.
import { useEffect } from "react";
import { toast } from "sonner";

export const SAVED_COPY_ATTR = "data-rc-saved-copy";
export const SAVED_COPY_TOAST_ID = "rc-saved-copy";

/** "You're looking at a saved copy from 08:13. …" (the time in the viewer's locale; no time when unknown). */
export function savedCopyText(savedAt: string | null, locale?: string): string {
  const at = savedAt ? Date.parse(savedAt) : NaN;
  const when = Number.isFinite(at) ? ` from ${new Date(at).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}` : "";
  return `You're looking at a saved copy${when}. We couldn't reach ReplayChess, so ratings and games here may be out of date.`;
}

export function SavedCopyNotice() {
  useEffect(() => {
    const savedAt = document.documentElement.getAttribute(SAVED_COPY_ATTR);
    if (savedAt === null) return;
    toast.warning(savedCopyText(savedAt === "1" ? null : savedAt), {
      id: SAVED_COPY_TOAST_ID,
      duration: Infinity,
      action: { label: "Reload", onClick: () => window.location.reload() },
    });
  }, []);
  return null;
}
