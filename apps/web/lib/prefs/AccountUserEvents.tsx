"use client";
// <AccountUserEvents/> (phase-10 plan §5.4 `milestone:awarded`, §8.9; WP3 acceptance 3.4 "award toast"): the signed-in
// tab's app-wide account events, mounted once by <PrefsBootstrap> while `account-v3` is on: the milestone toast and its
// caches (lib/realtime/handlers/milestones.ts), and the notification prompt's `bank_add` moment (`mistakes:added` with
// new mistakes; features/notifications/auto-prompt.ts decides whether it opens), and `export:ready` outside Settings ›
// Account (§5.4: the toast "Your data export is ready [Download]"; that page shows it in its own row; verify-2 m12).
// All attach passively to the tab's connection now and whenever one is booted later (they never open the socket).
// Renders nothing.
import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getRealtime, onRealtimeBooted, type RealtimeConnection } from "@/lib/realtime/connection";
import { attachAppMilestoneEvents, detachAppMilestoneEvents } from "@/lib/realtime/handlers/milestones";
import { EXPORT_READY_EVENT, exportReadyOf } from "@/lib/realtime/handlers/account";
import { qk } from "@/lib/api/keys";
import { notify } from "@/components/ui/toast";

export function AccountUserEvents(): null {
  const qc = useQueryClient();
  useEffect(() => {
    attachAppMilestoneEvents(qc, null);
    const off = onRealtimeBooted((rt) => attachAppMilestoneEvents(qc, null, rt));
    return () => {
      off();
      detachAppMilestoneEvents(getRealtime());
    };
  }, [qc]);
  useEffect(() => {
    const bankAdds = new Map<object, () => void>();
    const listen = (rt: RealtimeConnection | null) => {
      if (!rt || bankAdds.has(rt)) return;
      bankAdds.set(
        rt,
        rt.on<{ added?: unknown }>("mistakes:added", (frame) => {
          if (frame && typeof frame.added === "number" && frame.added > 0) void import("@/features/notifications/auto-prompt").then((m) => m.maybeOpenNotifPrompt("bank_add"));
        }),
      );
    };
    listen(getRealtime());
    const off = onRealtimeBooted(listen);
    return () => {
      off();
      for (const stop of bankAdds.values()) stop();
    };
  }, []);
  useEffect(() => {
    const exports = new Map<object, () => void>();
    const listen = (rt: RealtimeConnection | null) => {
      if (!rt || exports.has(rt)) return;
      exports.set(
        rt,
        rt.on<unknown>(EXPORT_READY_EVENT, (frame) => {
          const ready = exportReadyOf(frame);
          if (!ready) return;
          void qc.invalidateQueries({ queryKey: qk.account.exportStatus() });
          if (window.location.pathname === "/settings/account") return;
          notify.success("Your data export is ready", {
            id: `export:${ready.jobRef}`,
            action: { label: "Download", onClick: () => window.location.assign(EXPORT_DOWNLOAD_PATH) },
          });
        }),
      );
    };
    listen(getRealtime());
    const off = onRealtimeBooted(listen);
    return () => {
      off();
      for (const stop of exports.values()) stop();
    };
  }, [qc]);
  return null;
}

/** ExportRow's link: 302 to the archive's short-lived presigned URL (features/account/ExportRow.tsx). */
const EXPORT_DOWNLOAD_PATH = "/api/me/export/download";
