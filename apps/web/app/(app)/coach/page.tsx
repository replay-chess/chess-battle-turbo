// /coach, the general thread (phase-07 plan §4.3, §5.4; D11: `/coach?q=<text>` for the palette's Ask). A server
// component: the gate (repeated from the layout: soft navigations skip layouts), then one loader (getCoachPage: the
// newest analysed game, the general thread with its tail, the quota; §9.2) into the key the screen reads
// (`qk.coach.context({scope:"general"})`), so the first paint makes no /api request. With no analysed game the
// screen renders its empty state ("The Coach Needs a Game to Look At") and makes no client query, so nothing is seeded.
import { HydrationBoundary } from "@tanstack/react-query";
import { CoachScreen } from "@/features/coach/CoachScreen";
import { qk } from "@/lib/api/keys";
import { requestNow } from "@/lib/api/now";
import { getCoachPage } from "@/lib/coach/context.server";
import { dehydrateFor, getServerQueryClient } from "@/lib/query/server";
import { CoachShortcuts } from "./CoachShortcuts";
import { coachGate, coachParams } from "./gate";

export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

export default async function GeneralCoachPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const [{ viewer, flags }, sp] = await Promise.all([coachGate(), searchParams]);
  const { q, from } = coachParams(sp);
  // Never null for the general scope (a member always has a general context, analysed games or not).
  const page = await getCoachPage(viewer, { scope: "general" }, { now: await requestNow(), flags });
  const qc = getServerQueryClient();
  if (page?.plyView) qc.setQueryData(qk.coach.context({ scope: "general" }), page.context);
  return (
    <HydrationBoundary state={dehydrateFor(qc)}>
      <CoachShortcuts />
      <CoachScreen scope="general" plyView={page?.plyView ?? null} initialQ={q} from={from} />
    </HydrationBoundary>
  );
}
