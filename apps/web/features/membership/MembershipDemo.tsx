"use client";
// The Membership screens on fixtures for /dev/ui/account/{membership,plan-switch,cancel}?state= (phase-10 plan §4.0
// "Demo routes"): the real components inside the real Settings shell, over views derived by `deriveMembershipView`
// from fixture rows (./fixtures.ts), no requests. For the design states real data cannot reach on demand (every
// billing state at a fixed date, the provider's preview timeout, a failed cancel, the loading skeleton).
import "./membership.css";
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CreditCard } from "lucide-react";
import { ChromeProvider } from "@/components/shell/chrome-context";
import { PrefsContext, createPrefsStore, defaultSections } from "@/lib/prefs/store";
import { SettingsDetail } from "@/features/settings/SettingsDetail";
import { SettingsProviders } from "@/features/settings/SettingsProviders";
import { SettingsShell } from "@/features/settings/SettingsShell";
import { CancelFlowDialog, type CancelState } from "./CancelFlowDialog";
import { MembershipBody } from "./MembershipBody";
import { PlanSwitchDialog, type SwitchState } from "./PlanSwitchDialog";
import { cardLine } from "./copy";
import { DEMO_NOW, DEMO_PREVIEW, DEMO_TZ, demoDetails, demoView } from "./fixtures";

function Frame({ summary, children }: { summary: string; children: React.ReactNode }) {
  const [qc] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, enabled: false } } }));
  const [store] = useState(() => createPrefsStore("demo", { play: {}, version: 1, updatedAt: null, sections: defaultSections() }));
  return (
    <QueryClientProvider client={qc}>
      <ChromeProvider mode="shell">
        <PrefsContext value={store}>
          <SettingsProviders sections={defaultSections()}>
            <div className="h-dvh">
              <SettingsShell
                member
                trainingOn
                summaries={{ account: "r••••@gmail.com", connected: "Chess.com linked", membership: summary, training: "10 a day · 5 new · 08:00" }}
                profileHref="/profile"
                displayName="knightowl_88"
                forcedSection="membership"
              >
                <SettingsDetail title="Membership" icon={CreditCard} testId="settings-section-membership">
                  {children}
                </SettingsDetail>
              </SettingsShell>
            </div>
          </SettingsProviders>
        </PrefsContext>
      </ChromeProvider>
    </QueryClientProvider>
  );
}

const ctx = { timeZone: DEMO_TZ, now: DEMO_NOW };
const noop = () => {};

/** `/dev/ui/account/membership?state=` (the 13 states; `phase=scheduled` shows a pause before it starts). */
export function MembershipDemo({ state, params }: { state: string; params: Readonly<Record<string, string | undefined>> }) {
  const client = state === "loading" || state === "error";
  const key = state === "paused" && params.phase === "scheduled" ? "paused_scheduled" : client ? "active" : state;
  const view = demoView(key);
  const details = params.details === "loading" ? { status: "loading" as const } : params.details === "degraded" ? { status: "ready" as const, data: { card: null, invoices: [], degraded: true } } : { status: "ready" as const, data: demoDetails(key) };
  return (
    <Frame summary={client ? "Coaching · monthly" : view.summary}>
      <MembershipBody view={client ? null : view} state={client ? (state as "loading" | "error") : null} details={details} ctx={ctx} onAction={noop} onRetry={noop} />
    </Frame>
  );
}

/** `/dev/ui/account/plan-switch?state=` (V4PlanSwitch's 9 states; `trial` on a trialing member). */
export function PlanSwitchDemo({ state }: { state: string }) {
  const base = state === "trial" ? "trial" : state === "downgrade" ? "active_yearly" : "active";
  const view = demoView(base);
  const to = state === "downgrade" ? "monthly" : state === "same_plan" ? "monthly" : "yearly";
  const s = state as SwitchState;
  return (
    <Frame summary={view.summary}>
      <MembershipBody view={view} details={{ status: "ready", data: demoDetails(base) }} ctx={ctx} onAction={noop} onRetry={noop} />
      <PlanSwitchDialog
        open
        onOpenChange={noop}
        view={view}
        to={to}
        ctx={ctx}
        card={cardLine(demoDetails(base).card)}
        onUpdatePayment={noop}
        demo={{
          state: s,
          preview: state === "preview" || state === "confirming" || state === "done" ? DEMO_PREVIEW : null,
          error: state === "error" ? { code: "conflict", message: "" } : null,
        }}
      />
    </Frame>
  );
}

/** `/dev/ui/account/cancel?state=` (V4CancelSub's 8 states + `paused`). */
export function CancelDemo({ state }: { state: string }) {
  const trial = state === "trial_offer" || state === "trial_done";
  const base = trial ? "trial" : "active";
  const view = demoView(base);
  const doneView = state === "done" ? demoView("cancelling") : state === "trial_done" ? demoView("trial_cancelled") : state === "paused" ? demoView("paused_scheduled") : view;
  return (
    <Frame summary={view.summary}>
      <MembershipBody view={view} details={{ status: "ready", data: demoDetails(base) }} ctx={ctx} onAction={noop} onRetry={noop} />
      <CancelFlowDialog
        open
        onOpenChange={noop}
        view={state === "done" || state === "trial_done" || state === "paused" ? doneView : view}
        ctx={ctx}
        step={state === "reason" || state === "submitting" || state === "error" ? "reason" : "offer"}
        onStepChange={noop}
        onSwitchYearly={noop}
        mistakes={41}
        demo={{ state: state as CancelState, reason: state === "submitting" || state === "error" ? "too_expensive" : null }}
      />
    </Frame>
  );
}

