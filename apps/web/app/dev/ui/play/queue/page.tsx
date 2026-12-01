import type { Metadata } from "next";
import { queueEventFixtures, queueJoinOkFixture } from "@repo/contracts/socket/fixtures/queue";
import { ViewportStage } from "@/components/layout/ViewportStage";
import { AppShellView } from "@/components/shell/AppShellView";
import { demoModel, QUEUE_ERROR_VARIANTS, QUEUE_STATES, type QueueState } from "@/features/play/queue/queue-machine";
import { QueueScreen } from "@/features/play/queue/QueueScreen";
import { stageUser } from "../../stage/demo-data";

export const metadata: Metadata = { title: "Matchmaking Demo", robots: { index: false, follow: false } };

type SearchParams = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** What the eyebrow clocks read in screenshots: "Searching · 0:07", "· 0:21" once widened (the boards' values). */
const ELAPSED: Partial<Record<QueueState, number>> = { searching: 7_000, widened: 21_000 };

/**
 * `/dev/ui/play/queue` (phase-09 plan §4.10): the queue screen on the contract fixtures, no socket, no requests.
 *   state=<initializing|searching|widened|cancelling|error|offline|timeout|creating>   (default searching)
 *   variant=<in_game|rate_limited|moved>   the error variants      pos=<legend|start>   merged=1 the merged copy
 *   offline_action=1   P11's "Play vs Bot Offline" slot filled      chrome=none   no app shell
 */
export default async function QueueDemoPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const p = await searchParams;
  const s = one(p.state);
  const state: QueueState = (QUEUE_STATES as readonly string[]).includes(s ?? "") ? (s as QueueState) : "searching";
  const v = one(p.variant);
  const variant = (QUEUE_ERROR_VARIANTS as readonly string[]).includes(v ?? "") ? (v as (typeof QUEUE_ERROR_VARIANTS)[number]) : null;
  const pos = one(p.pos) === "start" ? "start" : "legend";
  const merged = one(p.merged) === "1";
  const ack = queueJoinOkFixture({ position: pos });
  const events = queueEventFixtures();
  const now = ack.serverNow;
  const model = demoModel({
    state,
    variant,
    ack,
    now,
    status: { range: events["queue:status"].range, merged },
    matched: events["queue:matched"],
    searchedMs: merged ? 60_004 : 60_012,
  });
  const screen = (
    <QueueScreen
      key={`${state}-${variant}-${pos}-${merged}`}
      initial={{
        params: { tc: ack.preset, pos, color: "white" },
        preview: ack.preview,
        me: { name: "knightowl_88", initials: "KO", avatarUrl: null, rating: "1184?", ratingValue: ack.rating.value },
      }}
      demo={{ model, frozenNow: now + (ELAPSED[state] ?? 0) }}
      offlineAction={one(p.offline_action) === "1" ? { label: "Play vs Bot Offline", href: "/play?tab=bot" } : undefined}
    />
  );
  if (one(p.chrome) === "none") return <ViewportStage>{screen}</ViewportStage>;
  return (
    <AppShellView user={stageUser({ payment: false, stress: false })} demo hideTabBar currentKey="play">
      {screen}
    </AppShellView>
  );
}
