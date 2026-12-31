// The pure decisions of the v3 tournament pages (phase-12 plan §4.0 route map, D12-9), kept out of the server-only page
// helpers (./pages.server.tsx) so they are unit-tested (routing.test.ts):
//   viewerKindOf    who the screens address: signed out, member, trial-eligible non-member, lapsed (trial used)
//   roomRedirect    `/t/[slug]`'s status router: finished → its results, cancelled → the list with `?cancelled=<slug>`
//   resultsRedirect `/t/[slug]/results` while not finished → the room (cancelled → the list)
import { tournamentPath, tournamentResultsPath, type TournamentPhaseName } from "@repo/contracts/http/tournaments.plain";
import type { ViewerKind } from "./derive";

type EntitlementLike = { entitlement: { member: boolean; trial: { eligible: boolean } } };

/** D12-9 / §4.1 `free`: member → the CTAs; not entitled + trial eligible → the trial CTA; otherwise renew (lapsed). */
export function viewerKindOf(viewer: EntitlementLike | null): ViewerKind {
  if (!viewer) return "signed_out";
  if (viewer.entitlement.member) return "member";
  if (viewer.entitlement.trial.eligible) return "trial_eligible";
  return "lapsed";
}

const cancelledList = (slug: string) => `/tournaments?cancelled=${encodeURIComponent(slug)}`;

export function roomRedirect(slug: string, phase: TournamentPhaseName): string | null {
  if (phase === "finished") return tournamentResultsPath(slug);
  if (phase === "cancelled") return cancelledList(slug);
  return null;
}

export function resultsRedirect(slug: string, phase: TournamentPhaseName): string | null {
  if (phase === "cancelled") return cancelledList(slug);
  return phase === "finished" ? null : tournamentPath(slug);
}

/**
 * fix-r20 item 5: whether a results page may be indexed (§11.2, O12-6; FIX-2 S4): only a finished public arena. An
 * invite-only arena is unlisted (D12-8), so its results never are. (Non-production builds add noindex everywhere on top.)
 */
export function resultsIndexable(visibility: "public" | "invite" | null | undefined, finished: boolean): boolean {
  return visibility === "public" && finished;
}
