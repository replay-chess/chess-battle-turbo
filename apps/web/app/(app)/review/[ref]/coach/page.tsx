// /review/[ref]/coach, a game thread (phase-07 plan §4.2, §5.2; D11: `?ply=<n>&explain=1&q=<text>&from=<source>`).
// A server component, dynamic: the gates (repeated from the layouts: soft navigations skip layouts; every read is
// cache()'d), then one loader, getCoachPage (§9.2: the game with its analysis and review, then the thread tail and the
// quota in parallel), into the ply-free key the screen reads (D20: `qk.coach.context({scope:"game", gameRef})`), so
// the first paint makes no /api request. The per-ply view (position, explain card, starter, chips) is the RSC prop
// `plyView`; a new ply is a new URL. Null from the loader (no such game for this viewer, or a game still in play,
// D12) is the same 404 as a game that is not theirs. An unanalysed game renders the screen's not-ready state.
import { HydrationBoundary } from "@tanstack/react-query";
import { notFound } from "next/navigation";
import { CoachScreen } from "@/features/coach/CoachScreen";
import { reviewGate } from "@/features/review/gate.server";
import { qk } from "@/lib/api/keys";
import { requestNow } from "@/lib/api/now";
import { getCoachPage } from "@/lib/coach/context.server";
import { dehydrateFor, getServerQueryClient } from "@/lib/query/server";
import { CoachShortcuts } from "@/app/(app)/coach/CoachShortcuts";
import { coachGate, coachParams } from "@/app/(app)/coach/gate";

export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

export default async function ReviewCoachPage({ params, searchParams }: { params: Promise<{ ref: string }>; searchParams: Promise<SearchParams> }) {
  const [{ ref }, sp] = await Promise.all([params, searchParams]);
  await reviewGate(ref, "/coach");
  const { viewer, flags } = await coachGate();
  const { q, from, explain, ply } = coachParams(sp);
  const page = await getCoachPage(viewer, { scope: "game", gameRef: ref, ply, explain }, { now: await requestNow(), flags });
  if (!page) notFound();
  const qc = getServerQueryClient();
  qc.setQueryData(qk.coach.context({ scope: "game", gameRef: ref }), page.context);
  return (
    <HydrationBoundary state={dehydrateFor(qc)}>
      <CoachShortcuts />
      <CoachScreen scope="game" gameRef={ref} plyView={page.plyView} initialQ={q} from={from} />
    </HydrationBoundary>
  );
}
