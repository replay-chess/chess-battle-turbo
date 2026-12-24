"use client";
// Settings › Notifications (phase-10 plan §4.10, §5.2; board DR/V4SettingsNotifications). Top to bottom: the push
// banner (fixed 72 px slot; state from usePushState), the time-zone mismatch modifier, the channel table, the daily
// training reminder (select + "In <zone> · Change" → Settings › Training) and quiet hours (synced preference leaves),
// then P11's Install app row. [Enable push] opens the pre-permission prompt at `?modal=notif-prompt` (loaded on
// demand); "Send a test" → ME-10b, 429 → a countdown; "Turn off" → unsubscribe + ME-10a.
import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Bell } from "lucide-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { PushSubscriptionList } from "@repo/contracts/http/notifications";
import { Select } from "@/components/ui/field";
import { SwitchRow } from "@/components/ui/switch";
import { notify } from "@/components/ui/toast";
import { openInstallPrompt } from "@/components/pwa/open-install-prompt";
import { isApiError } from "@/lib/api/errors";
import { qk } from "@/lib/api/keys";
import { usePrefs, useSetPref } from "@/lib/prefs/store";
import { SavePill } from "@/features/settings/SavePill";
import { SettingGroup, SettingRow, SettingsDetail } from "@/features/settings/SettingsDetail";
import { trackSettings } from "@/features/settings/telemetry";
import { debugReminderTime, isProductReminderTime, reminderOptions } from "./debug-reminder";
import { snoozeNotifPrompt } from "./dismissals";
import { InstallAppRow } from "./InstallAppRow";
import type { GrantedResult, PromptState } from "./NotifPromptDialog";
import { ChannelTable } from "./ChannelTable";
import { closeNotifPrompt, NOTIF_PROMPT_MODAL, notifPromptEntry, openNotifPrompt } from "./prompt-url";
import { pushSwitchesEnabled, type PushUiState } from "./push-state";
import { PushBanner } from "./PushBanner";
import { grantedToastText } from "./reminder";
import { sendTestPush, unsubscribeDevice } from "./subscribe";
import { TimeZoneMismatchBanner } from "./TimeZoneMismatchBanner";
import { useTournamentRowsVisible } from "./tournament-rows";
import { usePushState, withDevice, withoutDevice } from "./usePushState";

const NotifPromptDialog = dynamic(() => import("./NotifPromptDialog").then((m) => m.NotifPromptDialog), { ssr: false });

export interface NotificationsSectionProps {
  /** The member's stored zone (`users."timeZone"`). */
  timeZone: string;
  /** NEXT_PUBLIC_VAPID_PUBLIC_KEY, read by the page on the server (null: push is not configured here). */
  vapidPublicKey: string | null;
  /** Settings › Training exists for this member (the "Change" link). */
  trainingOn: boolean;
  /** `?debugReminder=1` on a non-production app (debug-reminder.ts). */
  debugReminder: boolean;
  /** Demo routes force the browser-dependent states. */
  forced?: {
    push?: PushUiState;
    prompt?: PromptState;
    tzDevice?: string | null;
    tournaments?: boolean;
    install?: boolean;
  };
}

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function NotificationsSection({ timeZone, vapidPublicKey, trainingOn, debugReminder, forced }: NotificationsSectionProps) {
  const qc = useQueryClient();
  const router = useRouter();
  const params = useSearchParams();
  const notifications = usePrefs((p) => p.notifications);
  const set = useSetPref();
  const tournaments = useTournamentRowsVisible(forced?.tournaments);
  const { state, device, refresh } = usePushState({ vapidPublicKey, forced: forced?.push });
  const [zone, setZone] = useState(timeZone);
  const [waitUntil, setWaitUntil] = useState<number | null>(null);
  const [now, setNow] = useState(0);
  const [debugTime, setDebugTime] = useState<string | null>(null);
  const promptOpen = forced?.prompt !== undefined || params?.get("modal") === NOTIF_PROMPT_MODAL;

  useEffect(() => {
    if (debugReminder) setDebugTime(debugReminderTime(zone, new Date()));
  }, [debugReminder, zone]);

  useEffect(() => {
    if (waitUntil === null) return;
    const tick = () => {
      const t = Date.now();
      setNow(t);
      if (t >= waitUntil) setWaitUntil(null);
    };
    tick();
    const id = setInterval(tick, 1_000);
    return () => clearInterval(id);
  }, [waitUntil]);

  const test = useMutation({
    mutationFn: (id: string) => sendTestPush(id),
    onSuccess: () => {
      trackSettings("push_test_sent", {});
      notify.success("Test sent. It should arrive in a few seconds.");
    },
    onError: (err) => {
      if (isApiError(err) && err.code === "rate_limited") setWaitUntil(Date.now() + (err.retryAfterSec ?? 60) * 1_000);
      else if (isApiError(err) && err.code === "conflict") refresh();
    },
    meta: { object: "the test notification", verb: "send", rateLimitUi: "inline" },
  });

  const turnOff = useMutation({
    mutationFn: (id: string) => unsubscribeDevice(id),
    onSuccess: (_d, id) => {
      qc.setQueryData<PushSubscriptionList>(qk.push.subscriptions(), (old) => withoutDevice(old, id));
      refresh();
    },
    meta: { object: "push on this device", verb: "turn off" },
  });

  const onGranted = ({ item, nextReminderAt, remindersOn }: GrantedResult) => {
    qc.setQueryData<PushSubscriptionList>(qk.push.subscriptions(), (old) => withDevice(old, item));
    refresh();
    closeNotifPrompt();
    notify.success(grantedToastText({ remindersOn, reminderTime: notifications.reminderTime, timeZone: zone, nextReminderAt, now: new Date() }), {
      action: { label: "Change", onClick: () => router.push("/settings/notifications") },
    });
  };

  const waitSec = waitUntil !== null ? Math.max(0, Math.ceil((waitUntil - (now || Date.now())) / 1_000)) : null;
  const options = reminderOptions(notifications.reminderTime, debugTime);

  return (
    <SettingsDetail title="Notifications" icon={Bell} pill={<SavePill />} testId="settings-section-notifications">
      <PushBanner
        state={state}
        onEnable={() => openNotifPrompt("settings")}
        onTest={() => (device ? test.mutate(device.id) : undefined)}
        onTurnOff={() => (device ? turnOff.mutate(device.id) : undefined)}
        onCheckAgain={refresh}
        onShowHow={() => openInstallPrompt({ source: "notifications_ios" })}
        testBusy={test.isPending}
        testWaitSec={waitSec}
      />
      <TimeZoneMismatchBanner stored={zone} onZoneChanged={setZone} forcedDevice={forced?.tzDevice} />
      <ChannelTable pushUsable={pushSwitchesEnabled(state)} tournaments={tournaments} />
      <SettingGroup title="Daily training reminder">
        <SettingRow id="nt-reminder" label="Remind me at" description="Only when you have mistakes due">
          <Select
            aria-label="Reminder time"
            className="w-[140px]"
            value={notifications.reminderTime}
            onChange={(e) => {
              const value = e.currentTarget.value;
              set("notifications.reminderTime", value);
              if (isProductReminderTime(value)) trackSettings("reminder_time_changed", { time: value });
            }}
            data-testid="reminder-time"
          >
            {options.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </SettingRow>
        <p className="m-0 pb-2 text-ui text-cb-text-soft" data-testid="reminder-zone">
          In {zone}
          {trainingOn ? (
            <>
              {" · "}
              <Link href="/settings/training" className="inline-flex min-h-11 items-center text-cb-text underline underline-offset-3">
                Change
              </Link>
            </>
          ) : null}
        </p>
        <SwitchRow
          label="Quiet hours"
          description="22:00 to 08:00, nothing but a game or tournament that is starting"
          checked={notifications.quietHours.enabled}
          onCheckedChange={(v) => {
            set("notifications.quietHours.enabled", v);
            trackSettings("quiet_hours_toggled", { on: v });
          }}
          data-testid="quiet-hours"
        />
      </SettingGroup>
      <InstallAppRow forced={forced?.install} />
      {promptOpen ? (
        <NotifPromptDialog
          entry={notifPromptEntry()}
          vapidPublicKey={vapidPublicKey}
          tournaments={tournaments}
          forced={forced?.prompt}
          onClose={(reason) => {
            if (reason === "not_now") snoozeNotifPrompt(storage(), Date.now());
            if (forced?.prompt === undefined) closeNotifPrompt();
          }}
          onGranted={onGranted}
        />
      ) : null}
    </SettingsDetail>
  );
}
