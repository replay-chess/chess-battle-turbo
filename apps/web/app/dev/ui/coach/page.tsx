import type { Metadata } from "next";
import Link from "next/link";
import { FALLBACK_REASONS, type FallbackReason } from "@repo/contracts/http/coach";
import type { SubscriptionReason } from "@repo/contracts/http/codes";
import { ViewportStage } from "@/components/layout/ViewportStage";
import { AppShellView } from "@/components/shell/AppShellView";
import { DEMO_PAYWALL_REASONS, DEMO_STATES, QUOTA_FIXTURES, type DemoState, type QuotaFixture } from "@/features/coach/fixtures";
import { GalleryFrame } from "../_components/Specimen";
import { stageUser } from "../stage/demo-data";
import { CoachDemo } from "./CoachDemo";

export const metadata: Metadata = { title: "Coach Demo", robots: { index: false, follow: false } };

type SearchParams = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** The fair-use values `quota=` takes (§4.9); `ok` and `low` are the fixtures' non-capped states. */
const DEMO_QUOTAS = QUOTA_FIXTURES.filter((q) => q !== "ok" && q !== "low");
/** The fallback reasons `fallback=` takes (§4.9): `timeout` reads as `upstream` on screen. */
const DEMO_FALLBACKS = FALLBACK_REASONS.filter((r) => r !== "timeout");
/** The states whose board shows one earlier exchange (V3CoachRateLimit, V3CoachPaywall) unless `history=` says otherwise. */
const SEEDED: readonly DemoState[] = ["ratelimit", "paywall"];

const isState = (v: string | undefined): v is DemoState => (DEMO_STATES as readonly string[]).includes(v ?? "");

/**
 * `/dev/ui/coach` (phase-07 plan §4.9): the coach screen in each state, on the G-01 fixtures, with a scripted in-memory
 * stream and no network. Fails closed outside dev/test (app/dev/layout.tsx; test-hook registry `dev-routes`). Params:
 *   state=suggested|explain|typing|streaming|stopped|error|ratelimit|paywall|not_ready|offline|in_flight   (none: index)
 *   reason=trial_used|expired|payment_failed   (paywall; default trial_used)
 *   fallback=unverified|upstream|engine_unavailable|refusal|paused   (error; default upstream)
 *   quota=day|month|trial|trial_day|cost   (a fair-use cap already reached: the fair-use pause on load)
 *   scope=game|general   history=0|3   stress=1   chrome=none (no app shell)   device=…  (accepted for the device suite)
 */
export default async function CoachDemoPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const p = await searchParams;
  const s = one(p.state);
  const stress = one(p.stress) === "1";
  if (!isState(s) && !stress) return <StateIndex />;
  const state: DemoState = isState(s) ? s : "suggested";
  const r = one(p.reason);
  const reason: SubscriptionReason = (DEMO_PAYWALL_REASONS as readonly string[]).includes(r ?? "") ? (r as SubscriptionReason) : "trial_used";
  const f = one(p.fallback);
  const fallback: FallbackReason = (DEMO_FALLBACKS as readonly string[]).includes(f ?? "") ? (f as FallbackReason) : "upstream";
  const q = one(p.quota);
  const quota = (DEMO_QUOTAS as readonly string[]).includes(q ?? "") ? (q as QuotaFixture) : null;
  const scope = one(p.scope) === "general" ? "general" : "game";
  const h = one(p.history);
  const history = h === "3" ? 3 : h === "0" ? 0 : SEEDED.includes(state) ? 1 : 0;
  const props = { state, reason, fallback, quota, scope, history, stress } as const;
  const demo = <CoachDemo key={JSON.stringify(props)} {...props} />;
  if (one(p.chrome) === "none") return <ViewportStage>{demo}</ViewportStage>;
  return (
    <AppShellView
      user={stageUser({ payment: false, stress })}
      demo
      hideTabBar
      currentKey={scope === "game" ? "review" : null}
      backTo={scope === "game" ? { key: "review", href: "/dev/ui/review", label: "Review" } : null}
      navFlags={{ "review-v3": true }}
    >
      {demo}
    </AppShellView>
  );
}

function StateIndex() {
  const link = (href: string, text: string) => (
    <li key={href}>
      <Link className="font-mono text-label underline" href={href} prefetch={false}>
        {text}
      </Link>
    </li>
  );
  return (
    <GalleryFrame title="Coach Demo">
      <p className="mb-4 text-body text-cb-text-soft">
        The coach screen (phase-07 plan §4.2, §4.9) in each state, on the G-01 fixtures, with a scripted in-memory stream.
      </p>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-1" data-testid="coach-demo-index">
        {DEMO_STATES.map((st) => link(`/dev/ui/coach?state=${st}`, st))}
        {DEMO_PAYWALL_REASONS.map((r) => link(`/dev/ui/coach?state=paywall&reason=${r}`, `paywall · ${r}`))}
        {DEMO_FALLBACKS.map((r) => link(`/dev/ui/coach?state=error&fallback=${r}`, `error · ${r}`))}
        {DEMO_QUOTAS.map((q) => link(`/dev/ui/coach?state=ratelimit&quota=${q}`, `ratelimit · ${q}`))}
        {link("/dev/ui/coach?state=suggested&scope=general", "general")}
        {link("/dev/ui/coach?state=suggested&history=3", "history=3")}
        {link("/dev/ui/coach?state=streaming&stress=1&history=3", "streaming · stress=1")}
      </ul>
    </GalleryFrame>
  );
}
