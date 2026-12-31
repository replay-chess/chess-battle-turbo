import type { Metadata } from "next";
import { legendPoolUsable, positionOfTheDay } from "@repo/game-core/matchmaking/position-of-day";
import { ViewportStage } from "@/components/layout/ViewportStage";
import { AppShellView } from "@/components/shell/AppShellView";
import { HubDemo } from "@/features/play/hub/HubDemo";
import { buildHubInitial } from "@/features/play/hub/hub-data";
import { HUB_DEMO_POOL, HUB_DEMO_POSITIONS, HUB_STRESS_POSITION } from "@/features/play/hub/hub-fixtures";
import { initialOverrides } from "@/features/play/hub/hub-state";
import { HubSkeleton } from "@/features/play/hub/HubSkeleton";
import type { HubDemo as HubDemoState } from "@/features/play/hub/PlayHub";
import { stageUser } from "../../stage/demo-data";

export const metadata: Metadata = { title: "Play Hub Demo", robots: { index: false, follow: false } };

type SearchParams = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const STATES = ["default", "loading", "search_empty", "creating", "error", "limit"] as const;
type DemoState = (typeof STATES)[number];

/**
 * `/dev/ui/play/hub` (phase-09 plan §4.10): the hub on the design's fixtures, inside the real shell; no server data,
 * no socket, no requests, no preference writes.
 *   tab=<legend|bot|friend|online>   state=<default|loading|search_empty|creating|error|limit>
 *   reason=<trial_available|trial_used> (limit)   live=1 a game in progress   opponent=<name> the profile-link hint
 *   legendPool=0 the Online legend option hidden   offline=1 the CTAs need a connection   stress=1 the longest names
 *   positions=0 no legend positions at all   chrome=none no app shell   practice=1 the Legend tab on P8's practice route
 */
export default async function PlayHubDemoPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const p = await searchParams;
  const s = one(p.state);
  const state: DemoState = (STATES as readonly string[]).includes(s ?? "") ? (s as DemoState) : "default";
  const stress = one(p.stress) === "1";
  const now = new Date("2026-11-18T12:00:00.000Z");
  const practice = one(p.positions) === "0" ? [] : stress ? [HUB_STRESS_POSITION, ...HUB_DEMO_POSITIONS] : HUB_DEMO_POSITIONS;
  const tab = one(p.tab);
  const params: SearchParams = { tab: tab ?? "online", ...(one(p.opponent) ? { opponent: one(p.opponent) } : {}) };
  const prefs = { play: {}, version: 0, updatedAt: null };
  const initial = buildHubInitial(
    {
      practice,
      // practice=1: the Legend tab as a `learn-v3` member sees it (P8's practice route: the position's clock, locked,
      // and the practice note). Default off: the design boards (and the p09 visual baselines) show the pre-P8 tab.
      legendPractice: one(p.practice) === "1",
      legendPool: one(p.legendPool) === "0" ? [] : HUB_DEMO_POOL,
      legendPoolFlag: true,
      liveGame: one(p.live) === "1" ? { ref: "cm3p9livegame0001demo00001", opponentName: stress ? "Maximiliana_Kowalska" : "martin_k" } : null,
      prefs,
      viewer: {
        ref: "demo-knight-owl",
        name: stress ? "Maximiliana_Kowalska" : "knightowl_88",
        avatarUrl: null,
        ratings: [
          { pool: "BULLET", rating: 1102, games: 3, source: "row" },
          { pool: "BLITZ", rating: 1184, games: 42, source: "row" },
          { pool: "RAPID", rating: 1320, games: 12, source: "row" },
        ],
        price: null,
      },
      params,
      now,
    },
    { positionOfTheDay, usable: legendPoolUsable, overrides: initialOverrides(params, prefs.play) },
  );
  const reason = one(p.reason) === "trial_available" ? "trial_available" : "trial_used";
  const demo: HubDemoState = {
    ...(state === "creating" || state === "error" || state === "limit" ? { state } : {}),
    ...(state === "limit" ? { reason } : {}),
    ...(one(p.offline) === "1" ? { offline: true } : {}),
    ...(state === "search_empty" ? { query: "Capablanca endgame" } : {}),
  };
  const screen = state === "loading" ? <HubSkeleton /> : <HubDemo key={`${tab}-${state}`} initial={initial} demo={demo} />;
  if (one(p.chrome) === "none") return <ViewportStage>{screen}</ViewportStage>;
  return (
    <AppShellView user={stageUser({ payment: false, stress })} demo currentKey="play">
      {screen}
    </AppShellView>
  );
}
