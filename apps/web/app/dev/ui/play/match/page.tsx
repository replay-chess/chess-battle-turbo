import type { Metadata } from "next";
import { queueEventFixtures, queueJoinOkFixture } from "@repo/contracts/socket/fixtures/queue";
import { ViewportStage } from "@/components/layout/ViewportStage";
import { AppShellView } from "@/components/shell/AppShellView";
import { demoModel, MATCH_STATES, type MatchState } from "@/features/play/queue/queue-machine";
import { QueueScreen } from "@/features/play/queue/QueueScreen";
import { stageUser } from "../../stage/demo-data";

export const metadata: Metadata = { title: "Match Found Demo", robots: { index: false, follow: false } };

type SearchParams = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * `/dev/ui/play/match` (phase-09 plan §4.10): match found on the contract fixtures, no socket, no requests.
 *   state=<countdown|ready>   (default countdown)     pos=<legend|start>
 *   merged=1   paired on the opponent's preset (the "Matched on your opponent's time control" line)
 *   worst=1    the longest opponent name with an avatar       chrome=none   no app shell
 */
export default async function MatchDemoPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const p = await searchParams;
  const state: MatchState = (MATCH_STATES as readonly string[]).includes(one(p.state) ?? "") ? (one(p.state) as MatchState) : "countdown";
  const pos = one(p.pos) === "start" ? "start" : "legend";
  const merged = one(p.merged) === "1";
  const worst = one(p.worst) === "1";
  const ack = queueJoinOkFixture({ position: pos });
  const base = queueEventFixtures({ worst })["queue:matched"];
  const matched = { ...base, you: "w" as const, ...(merged ? { merged: true, preset: "3+2" as const } : worst ? {} : { merged: false }) };
  const now = ack.serverNow;
  const model = demoModel({ state: "matched", ack, now, matched });
  const screen = (
    <QueueScreen
      key={`${state}-${pos}-${merged}-${worst}`}
      initial={{
        params: { tc: ack.preset, pos, color: "white" },
        preview: ack.preview,
        me: { name: "knightowl_88", initials: "KO", avatarUrl: null, rating: "1184?", ratingValue: ack.rating.value },
      }}
      demo={{ model, frozenNow: now + (state === "ready" ? 3_000 : 0), matchState: state }}
    />
  );
  if (one(p.chrome) === "none") return <ViewportStage>{screen}</ViewportStage>;
  return (
    <AppShellView user={stageUser({ payment: false, stress: false })} demo hideTabBar currentKey="play">
      {screen}
    </AppShellView>
  );
}
