import type { Metadata } from "next";
import { challengePublicFixture } from "@repo/contracts/http/fixtures/p09";
import type { ChallengePublicStatus } from "@repo/contracts/http/challenges";
import { ACCEPT_PAGE_STATES, type AcceptPageState, type ServerAcceptState } from "@repo/domain/play/challengeState";
import { ViewportStage } from "@/components/layout/ViewportStage";
import { AppShellView } from "@/components/shell/AppShellView";
import { ChallengeAcceptScreen } from "@/features/play/challenge/ChallengeAcceptScreen";
import { ChallengeSkeleton } from "@/features/play/challenge/ChallengeSkeleton";
import { GuestTopBar } from "@/features/play/challenge/GuestTopBar";
import { stageUser } from "../../stage/demo-data";

export const metadata: Metadata = { title: "Challenge Accept Demo", robots: { index: false, follow: false } };

type SearchParams = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const STATUS: Record<ServerAcceptState, ChallengePublicStatus> = {
  default: "open",
  unavailable: "cancelled",
  already_started: "accepted",
  own_link: "open",
  paywalled: "open",
  logged_out: "open",
};

/**
 * `/dev/ui/play/accept` (phase-09 plan §4.10): the invitee's page on the contract fixtures, no server.
 *   state=<default|loading|joining|unavailable|already_started|own_link|paywalled|logged_out>   (default: default)
 *   guest=1  the signed-out header and "You" bar (implied by logged_out)
 *   reason=<trial_available|trial_used|expired>   the paywalled copy          start=<start|legend|shared>
 *   chrome=none  no app shell
 */
export default async function AcceptDemoPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const p = await searchParams;
  const s = one(p.state);
  const state: AcceptPageState = (ACCEPT_PAGE_STATES as readonly string[]).includes(s ?? "") ? (s as AcceptPageState) : "default";
  const guest = one(p.guest) === "1" || state === "logged_out";
  const start = one(p.start) === "legend" ? "legend" : one(p.start) === "shared" ? "shared" : "start";
  const server: ServerAcceptState = state === "loading" || state === "joining" ? "default" : state;
  const dto = challengePublicFixture(STATUS[server], { start });
  const reason = one(p.reason) === "trial_available" ? "trial_available" : one(p.reason) === "expired" ? "expired" : "trial_used";
  const screen =
    state === "loading" ? (
      <ChallengeSkeleton label="Loading the challenge" />
    ) : (
      <ChallengeAcceptScreen
        key={`${state}-${start}-${guest}`}
        code={dto.code}
        dto={dto}
        state={server}
        viewer={guest ? null : { name: "knightowl_88", initials: "KO", avatarUrl: null, rating: "1184" }}
        paywall={server === "paywalled" ? { reason, price: { priceCents: 499, interval: "month" }, onboarded: true } : null}
        demoState={state === "joining" ? "joining" : undefined}
      />
    );
  if (guest || one(p.chrome) === "none") {
    return (
      <ViewportStage topbarAlways={guest} topbar={guest ? <GuestTopBar returnTo={`/join/${dto.code}`} signedIn={false} /> : undefined}>
        {screen}
      </ViewportStage>
    );
  }
  return (
    <AppShellView user={stageUser({ payment: false, stress: false })} demo hideTabBar currentKey="play">
      {screen}
    </AppShellView>
  );
}
