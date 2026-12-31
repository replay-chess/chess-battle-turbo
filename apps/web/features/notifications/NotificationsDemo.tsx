"use client";
// Settings › Notifications and the pre-permission prompt on fixtures for /dev/ui/account/{notify,notif-prompt}?state=
// (phase-10 plan §4.0 "Demo routes"): the real components inside the real Settings shell over a local preferences
// store (no sync) and a seeded device list, with the browser-dependent states forced (permission denied, iOS outside
// the Home Screen app, an open permission request, a browser without push, the prompt's steps). Real data and real
// permission flows cover the same states in e2e/specs/account/{notifications,notif-prompt}.spec.ts.
import { useEffect, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PushSubscriptionList } from "@repo/contracts/http/notifications";
import { ChromeProvider } from "@/components/shell/chrome-context";
import { notify } from "@/components/ui/toast";
import { qk } from "@/lib/api/keys";
import { PrefsContext, createPrefsStore, defaultSections } from "@/lib/prefs/store";
import { SettingsProviders } from "@/features/settings/SettingsProviders";
import { SettingsShell } from "@/features/settings/SettingsShell";
import type { PromptState } from "./NotifPromptDialog";
import { NotificationsSection } from "./NotificationsSection";
import type { PushUiState } from "./push-state";
import { NOTIFY_DEMO_STATES, PROMPT_DEMO_STATES } from "./demo-states";

const FIXTURE_DEVICES: PushSubscriptionList = {
  items: [{ id: "psub_demo1", platform: "desktop", createdAt: "2026-11-20T10:00:00.000Z", lastSuccessAt: "2026-12-01T13:30:00.000Z", disabled: false, endpointHash: "0123456789abcdef" }],
};


function Frame({ children }: { children: React.ReactNode }) {
  const sections = defaultSections();
  const [store] = useState(() => createPrefsStore("demo", { play: {}, version: 3, updatedAt: null, sections }));
  const [qc] = useState(() => {
    const c = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    c.setQueryData(qk.push.subscriptions(), FIXTURE_DEVICES);
    return c;
  });
  return (
    <QueryClientProvider client={qc}>
      <ChromeProvider mode="shell">
        <PrefsContext value={store}>
          <SettingsProviders sections={sections}>
            <div className="h-dvh">
              <SettingsShell
                member
                trainingOn
                summaries={{ account: "r••••@gmail.com", connected: "Chess.com linked", membership: "Coaching · monthly", training: "10 a day · 5 new · 08:00" }}
                profileHref="/profile"
                displayName="knightowl_88"
                forcedSection="notifications"
              >
                {children}
              </SettingsShell>
            </div>
          </SettingsProviders>
        </PrefsContext>
      </ChromeProvider>
    </QueryClientProvider>
  );
}

export function NotifyDemo({ state, tournaments }: { state: string; tournaments: boolean }) {
  const push: PushUiState = state === "tz_mismatch" ? "push_off" : ((NOTIFY_DEMO_STATES as readonly string[]).includes(state) ? state : "push_off") as PushUiState;
  return (
    <Frame>
      <NotificationsSection
        timeZone="Asia/Kolkata"
        vapidPublicKey={null}
        trainingOn
        debugReminder={false}
        forced={{ push, tzDevice: state === "tz_mismatch" ? "Europe/London" : null, tournaments, install: state === "push_off" }}
      />
    </Frame>
  );
}

export function NotifPromptDemo({ state }: { state: string }) {
  const granted = state === "granted";
  const prompt: PromptState | undefined = granted ? undefined : ((PROMPT_DEMO_STATES as readonly string[]).includes(state) ? state : "ask") as PromptState;
  useEffect(() => {
    if (granted) notify.success("Reminders are on. Next one today at 19:00.", { action: { label: "Change", onClick: () => undefined } });
  }, [granted]);
  return (
    <Frame>
      <NotificationsSection
        timeZone="Asia/Kolkata"
        vapidPublicKey={null}
        trainingOn
        debugReminder={false}
        forced={{ push: granted ? "enabled" : "push_off", prompt, tzDevice: null, tournaments: false, install: false }}
      />
    </Frame>
  );
}
