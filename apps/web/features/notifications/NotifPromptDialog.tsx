"use client";
// The notification pre-permission prompt (phase-10 plan §4.11; board DR/V3NotifPrompt `ask | waiting | granted |
// denied | ios_install_first`). Loaded with next/dynamic by its hosts (NotificationsSection), so its code is not in the
// Settings chunk until `?modal=notif-prompt` opens it. ResponsiveDialog size sm (440 px), a sheet on phones.
//
//   ask                [Turn on] → waiting
//   waiting            Notification.requestPermission(): granted → subscribe (ME-9b) + the toggles' prefs in the same
//                      flush → the dialog closes and the host shows "Reminders are on. Next one today at 19:00."
//                      denied → denied; dismissed → ask
//   denied             3 steps; [I've allowed them] re-checks the permission (granted → silent subscribe)
//   ios_install_first  [Show me how] → P11's iOS steps (`openInstallPrompt({ source: "notif_prompt" })`)
import { useEffect, useState } from "react";
import Image from "next/image";
import { Bell } from "lucide-react";
import type { NotifPromptEntry } from "@repo/contracts/http/notifications.plain";
import { Button } from "@/components/ui/button";
import { ResponsiveDialog } from "@/components/ui/responsive-dialog";
import { Switch } from "@/components/ui/switch";
import { openInstallPrompt } from "@/components/pwa/open-install-prompt";
import { usePrefs, useSetPref } from "@/lib/prefs/store";
import { trackSettings } from "@/features/settings/telemetry";
import { readPushEnv } from "./push-state";
import { requestPermission, subscribeDevice, type DeviceSubscription } from "./subscribe";
import { publicHost } from "@/lib/public-origin";

export type PromptState = "ask" | "waiting" | "denied" | "ios_install_first";
export const PROMPT_STATES = ["ask", "waiting", "granted", "denied", "ios_install_first"] as const;

export type GrantedResult = DeviceSubscription & { remindersOn: boolean };

export interface NotifPromptDialogProps {
  entry: NotifPromptEntry;
  vapidPublicKey: string | null;
  /** The tournament toggle shows only under P12's flag (tournament-rows.ts). */
  tournaments: boolean;
  /** "Not now" (snooze) or Done / Esc / Back. */
  onClose: (reason: "not_now" | "close") => void;
  onGranted: (result: GrantedResult) => void;
  /** Demo routes force a state (no browser calls then). */
  forced?: PromptState;
}

/** The first state for this browser: iOS outside the Home Screen app → install first; blocked → denied. */
export function initialPromptState(env: { ios: boolean; standalone: boolean; pushManager: boolean; permission: NotificationPermission | null }): PromptState {
  if (env.ios && (!env.standalone || !env.pushManager)) return "ios_install_first";
  if (env.permission === "denied") return "denied";
  return "ask";
}

function PromptTitle({ children }: { children: React.ReactNode }) {
  return (
    <span className="flex flex-col items-start gap-3.5">
      <span aria-hidden="true" className="inline-flex size-10 items-center justify-center rounded-full bg-cb-fill text-cb-text">
        <Bell className="size-[18px]" />
      </span>
      <span>{children}</span>
    </span>
  );
}

function Preview({ time }: { time: string }) {
  return (
    <>
      <div aria-hidden="true" className="flex items-start gap-2.5 border border-cb-border bg-cb-fill p-3">
        <Image src="/icons/icon-48x48.png" alt="" width={32} height={32} className="size-8 shrink-0" />
        <span className="flex flex-col text-ui leading-[1.35]">
          <span className="font-medium">ReplayChess · {time}</span>
          <span>6 mistakes are due. About 4 minutes.</span>
        </span>
      </div>
      <p className="sr-only">Example: ReplayChess at {time}, 6 mistakes are due. About 4 minutes.</p>
    </>
  );
}

function ToggleRow({ id, label, sub, checked, onChange }: { id: string; label: string; sub: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label htmlFor={id} className="flex min-h-12 cursor-pointer items-center gap-3 py-1.5">
      <span className="flex min-w-0 flex-1 flex-col leading-[1.3]">
        <span className="text-body text-cb-text">{label}</span>
        <span className="text-ui text-cb-text-soft">{sub}</span>
      </span>
      <Switch id={id} checked={checked} onCheckedChange={onChange} aria-label={label} data-testid={id} />
    </label>
  );
}

export function NotifPromptDialog({ entry, vapidPublicKey, tournaments, onClose, onGranted, forced }: NotifPromptDialogProps) {
  const prefs = usePrefs((p) => p.notifications);
  const set = useSetPref();
  const [state, setState] = useState<PromptState>(forced ?? "ask");
  const [daily, setDaily] = useState(prefs.channels.mistakes_due?.push ?? true);
  const [challenge, setChallenge] = useState(prefs.channels.challenge?.push ?? true);
  // From the member's stored channel like the two above (default on): a fixed `false` here turned the "Tournament
  // starting" push off for everyone who accepted the prompt without touching it (FIX-1, found by notif-prompt.spec).
  const [tour, setTour] = useState(prefs.channels.tournament_start?.push ?? true);
  const [stillBlocked, setStillBlocked] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    trackSettings("notif_prompt_shown", { entry });
    if (forced !== undefined) return;
    setState(initialPromptState(readPushEnv(navigator as Navigator & { standalone?: boolean }, window as unknown as Parameters<typeof readPushEnv>[1])));
  }, [entry, forced]);

  const finish = async () => {
    const result = await subscribeDevice(vapidPublicKey);
    set("notifications.channels.mistakes_due.push", daily);
    set("notifications.channels.challenge.push", challenge);
    if (tournaments) set("notifications.channels.tournament_start.push", tour);
    onGranted({ ...result, remindersOn: daily });
  };

  const turnOn = async () => {
    if (state === "waiting" || forced !== undefined) return;
    setFailed(false);
    trackSettings("push_enable_clicked", { entry });
    setState("waiting");
    const permission = await requestPermission();
    trackSettings("push_permission_result", { result: permission === "granted" ? "granted" : permission === "denied" ? "denied" : "dismissed" });
    if (permission === "denied") return setState("denied");
    if (permission !== "granted") return setState("ask");
    try {
      await finish();
    } catch {
      setFailed(true);
      setState("ask");
    }
  };

  const recheck = async () => {
    if (forced !== undefined) return;
    const granted = typeof Notification !== "undefined" && Notification.permission === "granted";
    setStillBlocked(!granted);
    if (!granted) return;
    try {
      await finish();
    } catch {
      setFailed(true);
    }
  };

  const time = prefs.reminderTime;
  const waiting = state === "waiting";
  const title =
    state === "denied" ? "Notifications Are Blocked" : state === "ios_install_first" ? "Install the App First" : "Get a Nudge When Mistakes Are Due";

  return (
    <ResponsiveDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose("close");
      }}
      size="sm"
      title={<PromptTitle>{title}</PromptTitle>}
      data-testid="notif-prompt"
    >
      <div className="flex flex-col gap-3.5" data-state={state} data-testid="notif-prompt-body">
        {state === "ask" || state === "waiting" ? (
          <>
            <p className="m-0 text-sm text-cb-text-soft">One reminder a day at most, plus the things you pick. Your browser asks for permission next.</p>
            <Preview time={time} />
            <div className="flex flex-col">
              <ToggleRow id="prompt-daily" label="Daily training reminder" sub={`Every day at ${time}`} checked={daily} onChange={setDaily} />
              <ToggleRow id="prompt-challenge" label="Challenges from friends" sub="When someone sends you a link" checked={challenge} onChange={setChallenge} />
              {tournaments ? (
                <ToggleRow id="prompt-tournament" label="Tournament starts" sub="5 minutes before an event you joined" checked={tour} onChange={setTour} />
              ) : null}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Button variant="secondary" size="lg" onClick={() => onClose("not_now")} data-testid="prompt-not-now">
                Not now
              </Button>
              <Button size="lg" loading={waiting} loadingLabel="Waiting for your browser…" onClick={() => void turnOn()} data-testid="prompt-turn-on">
                Turn on
              </Button>
            </div>
            {waiting ? (
              <p role="status" className="m-0 text-ui text-cb-text-soft">
                Choose Allow in the box your browser just opened, near the address bar.
              </p>
            ) : null}
            {failed ? (
              <p role="alert" className="m-0 text-ui text-cb-bad" data-testid="prompt-failed">
                Push couldn&apos;t be turned on in this browser. Try again in a moment.
              </p>
            ) : null}
          </>
        ) : state === "denied" ? (
          <>
            <p className="m-0 text-sm text-cb-text-soft">Your browser is blocking notifications from {publicHost()}. To turn them back on:</p>
            <ol className="m-0 list-decimal space-y-1.5 pl-5 text-body">
              <li>Click the lock or settings icon left of the address.</li>
              <li>Find Notifications and choose Allow.</li>
              <li>Reload this page.</li>
            </ol>
            {stillBlocked ? (
              <p role="status" className="m-0 text-ui text-cb-text-soft" data-testid="prompt-still-blocked">
                Notifications are still blocked in this browser.
              </p>
            ) : null}
            <div className="grid grid-cols-2 gap-2">
              <Button variant="secondary" size="lg" onClick={() => onClose("close")} data-testid="prompt-done">
                Done
              </Button>
              <Button size="lg" onClick={() => void recheck()} data-testid="prompt-recheck">
                I&apos;ve allowed them
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="m-0 text-sm text-cb-text-soft">On iPhone and iPad, Safari only sends reminders to apps on your Home Screen. It takes three taps.</p>
            <Preview time={time} />
            <div className="grid grid-cols-2 gap-2">
              <Button variant="secondary" size="lg" onClick={() => onClose("not_now")} data-testid="prompt-not-now">
                Not now
              </Button>
              <Button
                size="lg"
                onClick={() => {
                  onClose("close");
                  openInstallPrompt({ source: "notif_prompt" });
                }}
                data-testid="prompt-show-how"
              >
                Show me how
              </Button>
            </div>
          </>
        )}
      </div>
    </ResponsiveDialog>
  );
}
