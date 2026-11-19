import type { Metadata } from "next";
import { challengePublicFixture, P09_SITE } from "@repo/contracts/http/fixtures/p09";
import type { ChallengePublicStatus } from "@repo/contracts/http/challenges";
import { SHARE_PAGE_STATES, type SharePageState } from "@repo/domain/play/challengeState";
import { ViewportStage } from "@/components/layout/ViewportStage";
import { AppShellView } from "@/components/shell/AppShellView";
import { ChallengeShareScreen } from "@/features/play/challenge/ChallengeShareScreen";
import { opponentHint } from "@/features/play/challenge/challenge-copy";
import { stageUser } from "../../stage/demo-data";

export const metadata: Metadata = { title: "Challenge Link Demo", robots: { index: false, follow: false } };

type SearchParams = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const STATUS: Record<SharePageState, ChallengePublicStatus> = {
  waiting: "open",
  copied: "open",
  joined: "accepted",
  expired: "expired",
  cancelled: "cancelled",
  error: "cancelled",
};

/**
 * `/dev/ui/play/challenge` (phase-09 plan §4.10): the creator's share page on the contract fixtures, no server, no socket.
 *   state=<waiting|copied|joined|expired|cancelled|error>   (default waiting)
 *   to=<username>   the hub's opponent hint        start=<start|legend|shared>   worst=1 the longest name and clock
 *   chrome=none     no app shell
 */
export default async function ChallengeDemoPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const p = await searchParams;
  const s = one(p.state);
  const state: SharePageState = (SHARE_PAGE_STATES as readonly string[]).includes(s ?? "") ? (s as SharePageState) : "waiting";
  const start = one(p.start) === "legend" ? "legend" : one(p.start) === "shared" ? "shared" : "start";
  const dto = challengePublicFixture(STATUS[state], { start, worst: one(p.worst) === "1" });
  // The waiting counter reads "0:42" in screenshots: the page renders 42 s after the fixture's creation.
  const nowMs = Date.parse(dto.createdAt) + 42_000;
  const screen = (
    <ChallengeShareScreen
      key={`${state}-${start}`}
      initial={dto}
      url={`${P09_SITE}/join/${dto.code}`}
      options={{ startFrom: "start", tc: dto.tc.preset, color: dto.creatorColor, rated: dto.rated }}
      to={opponentHint(one(p.to))}
      nowMs={nowMs}
      demoState={state}
    />
  );
  if (one(p.chrome) === "none") return <ViewportStage>{screen}</ViewportStage>;
  return (
    <AppShellView user={stageUser({ payment: false, stress: false })} demo hideTabBar currentKey="play">
      {screen}
    </AppShellView>
  );
}
