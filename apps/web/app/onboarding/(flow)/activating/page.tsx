// /onboarding/activating (phase-04 plan §4.7, §5.4 "Onboarding activating", §5.6, §8.5). The billing provider returns
// here: `?checkout=success&plan=…` (+ the provider's `checkout_id`; the server only acts on that checkout once it has
// read it and it is the viewer's). Server: the guard (a fresh pending checkout, `checkout=success`, or entitlement;
// else the plan), then the first paint from the database only: getActivation(…, {provider: false}) seeds
// `qk.billing.activation(key)`, getImportStatus seeds `qk.imports()`. The socket token is minted here and
// <RealtimeBoot> renders before the step, so the step's "activation" and "user" holds find the connection on their
// first effect.
import { HydrationBoundary } from "@tanstack/react-query";
import type { ActivationQuery } from "@repo/contracts/http/billing";
import { StaticBoard } from "@/components/board/StaticBoard";
import { ActivatingStep } from "@/components/onboarding/ActivatingStep";
import { serverBuildId } from "@/lib/api/context";
import { qk } from "@/lib/api/keys";
import { activationKeyOf } from "@/lib/api/queries/billing";
import { getActivation } from "@/lib/data/billing";
import { getImportStatus } from "@/lib/data/imports";
import { activeProviders, loadStepPage } from "@/lib/data/onboarding";
import { planChoiceParam } from "@/lib/onboarding/plan-view";
import { LEGEND_POSITION } from "@/lib/onboarding/sample-puzzles";
import { mintOnboardingSocketToken } from "@/lib/onboarding/socket-token";
import { dehydrateFor, getServerQueryClient } from "@/lib/query/server";
import { RealtimeBoot } from "@/lib/realtime/RealtimeBoot";

export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

function one(v: string | string[] | undefined, max: number): string | undefined {
  const s = Array.isArray(v) ? v[0] : v;
  return s && s.length <= max ? s : undefined;
}

export default async function OnboardingActivatingPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const { viewer, state, now } = await loadStepPage("activating", sp);
  const nowDate = new Date(now);
  const checkoutId = one(sp.checkout_id, 80);
  const params: ActivationQuery = { checkout_id: checkoutId && /^[A-Za-z0-9_-]+$/.test(checkoutId) ? checkoutId : undefined };
  const [initial, imports, token] = await Promise.all([
    getActivation(viewer, params, { provider: false, now: nowDate }),
    getImportStatus(viewer, { now: nowDate }),
    mintOnboardingSocketToken(viewer, now),
  ]);
  const isReturn = one(sp.checkout, 16) === "success" || !!params.checkout_id;

  const qc = getServerQueryClient();
  qc.setQueryData(qk.billing.activation(activationKeyOf(params)), initial);
  qc.setQueryData(qk.imports(), imports.data);

  return (
    <HydrationBoundary state={dehydrateFor(qc)}>
      <RealtimeBoot token={token} buildId={serverBuildId()} />
      <ActivatingStep
        params={params}
        initial={initial}
        isReturn={isReturn}
        // A lifetime purchase from onboarding returns here too (plan=lifetime).
        plan={planChoiceParam(one(sp.plan, 16))}
        timeZone={state.timeZone}
        linked={activeProviders(state)}
        board={<StaticBoard fen={LEGEND_POSITION.fen} label={LEGEND_POSITION.label} />}
      />
    </HydrationBoundary>
  );
}
