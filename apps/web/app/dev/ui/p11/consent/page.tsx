// /dev/ui/p11/consent (phase-11 plan §4 S21; owner WP-G): the cookie consent bar, preferences and saved toast in each
// state of V3CookieConsent / V3iPhoneCookie / V3iPadPCookie, on the real components with demo handlers (no cookie, no
// PUT, no event). Fails closed outside dev/test (app/dev/layout.tsx; prod-guard.spec.ts proves the 404). The live
// ConsentRoot steps aside on this path. The real states are reached from rows in Postgres by
// e2e/specs/system/consent.spec.ts.
//   state=bar|preferences|saved|gone
//   chrome=shell   inside the app shell (desktop/iPad L: the bar takes the ViewportStage's in-flow row)
//   chrome=page    a plain marketing-like page (default: the bar is fixed to the bottom; phones: the floating card)
import type { Metadata } from "next";
import { AppShellView } from "@/components/shell/AppShellView";
import { MarketingFooter } from "@/components/marketing/Footer";
import { MarketingTopNav } from "@/components/marketing/TopNav";
import { stageUser } from "../../stage/demo-data";
import { ConsentDemo } from "./ConsentDemo";
import { CONSENT_DEMO_STATES, type ConsentDemoState } from "./demo-states";

export const metadata: Metadata = { title: "Cookie Consent Demo", robots: { index: false, follow: false } };

type SearchParams = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

function stateOf(v: string | undefined): ConsentDemoState {
  return (CONSENT_DEMO_STATES as readonly string[]).includes(v ?? "") ? (v as ConsentDemoState) : "bar";
}

export default async function ConsentDemoPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const p = await searchParams;
  const state = stateOf(one(p.state));
  const demo = <ConsentDemo key={state} state={state} />;
  if (one(p.chrome) === "shell") {
    return (
      <AppShellView user={stageUser({ payment: false, stress: false })} demo currentKey="home" navFlags={{ "review-v3": true, train: true, home: true }}>
        <div className="flex min-h-full flex-col gap-3 p-6" data-rc-lock="">
          <h1 className="font-serif text-heading">Today&apos;s Training</h1>
          <p className="m-0 text-sm text-cb-text-soft">The page shrinks above the bar; nothing sits behind it.</p>
          <div className="min-h-0 flex-1 border border-cb-border bg-cb-surface" aria-hidden="true" />
          {demo}
        </div>
      </AppShellView>
    );
  }
  return (
    <div className="flex min-h-dvh flex-col bg-cb-bg font-sans text-cb-text">
      <MarketingTopNav />
      <main className="mx-auto flex w-full max-w-[1180px] flex-1 flex-col gap-3 px-6 py-10">
        <h1 className="font-serif text-heading">Cookie consent</h1>
        <p className="m-0 text-sm text-cb-text-soft">State: {state}</p>
      </main>
      {demo}
      <MarketingFooter variant="full" />
    </div>
  );
}
