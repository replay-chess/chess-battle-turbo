"use client";
// <NotifPromptHost/> (phase-10 plan §4.11; verify-1 M6): hosts the pre-permission prompt (`?modal=notif-prompt`) on
// every signed-in (app) page while `account-v3` is on, for the automatic entry points (auto-prompt.ts): after the first
// review, after the first bank add, from a challenge. Settings › Notifications hosts its own (with the page's state),
// so this host stays closed there. The dialog's code loads only when the URL opens it. Rendered by <PrefsBootstrap>
// inside a Suspense boundary (it reads the search params).
import { useEffect } from "react";
import dynamic from "next/dynamic";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import type { PushSubscriptionList } from "@repo/contracts/http/notifications";
import { notify } from "@/components/ui/toast";
import { qk } from "@/lib/api/keys";
import { usePrefs } from "@/lib/prefs/store";
import { registerNotifPromptHost } from "./auto-prompt";
import { snoozeNotifPrompt } from "./dismissals";
import type { GrantedResult } from "./NotifPromptDialog";
import { closeNotifPrompt, NOTIF_PROMPT_MODAL, notifPromptEntry } from "./prompt-url";
import { grantedToastText } from "./reminder";
import { useTournamentRowsVisible } from "./tournament-rows";
import { withDevice } from "./usePushState";

const NotifPromptDialog = dynamic(() => import("./NotifPromptDialog").then((m) => m.NotifPromptDialog), { ssr: false });

const SETTINGS_PATH = "/settings/notifications";

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function NotifPromptHost({ vapidPublicKey, timeZone }: { vapidPublicKey: string | null; timeZone: string }) {
  const params = useSearchParams();
  const pathname = usePathname() ?? "";
  const router = useRouter();
  const qc = useQueryClient();
  const reminderTime = usePrefs((p) => p.notifications.reminderTime);
  const tournaments = useTournamentRowsVisible();
  useEffect(() => registerNotifPromptHost(), []);
  const open = params?.get("modal") === NOTIF_PROMPT_MODAL && !pathname.startsWith(SETTINGS_PATH);
  if (!open) return null;

  const onGranted = ({ item, nextReminderAt, remindersOn }: GrantedResult) => {
    qc.setQueryData<PushSubscriptionList>(qk.push.subscriptions(), (old) => withDevice(old, item));
    closeNotifPrompt();
    notify.success(grantedToastText({ remindersOn, reminderTime, timeZone, nextReminderAt, now: new Date() }), {
      action: { label: "Change", onClick: () => router.push(SETTINGS_PATH) },
    });
  };
  return (
    <NotifPromptDialog
      entry={notifPromptEntry()}
      vapidPublicKey={vapidPublicKey}
      tournaments={tournaments}
      onClose={(reason) => {
        if (reason === "not_now") snoozeNotifPrompt(storage(), Date.now());
        closeNotifPrompt();
      }}
      onGranted={onGranted}
    />
  );
}
