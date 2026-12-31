"use client";
// <PrefsRealtime/> (phase-10 plan §5.3 "Other devices"): rendered right after a <RealtimeBoot> on pages that boot the
// socket, so the tab's app-wide preferences sync hears `prefs:updated` even when the socket was booted after
// <PrefsRoot> mounted (a soft navigation). Idempotent per connection; renders nothing. The app-wide subscription is
// passive (lib/realtime/handlers/prefs.ts); `hold` also keeps the "user" connection up while mounted, which Settings
// asks for so a change saved on another device shows at once. Without `hold` it never opens the socket.
import { useEffect } from "react";
import { getRealtime } from "@/lib/realtime/connection";
import { attachAppPrefsEvents } from "@/lib/realtime/handlers/prefs";
import { getAppPrefsTarget } from "./PrefsRoot";

export function PrefsRealtime({ hold = false }: { hold?: boolean }): null {
  useEffect(() => {
    attachAppPrefsEvents(getAppPrefsTarget());
    if (!hold) return;
    return getRealtime()?.acquire("user");
  }, [hold]);
  return null;
}
