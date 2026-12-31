// `/join/[code]` (phase-09 plan §4.5, §4.6, §7.6; interface-check §0.1, §0.3): the route class is public, so this
// layout does the redirects the middleware used to do for the legacy member page, and the ones the accept page needs,
// before the segment's loading.tsx streams (P2 FIX-A: a redirect after the skeleton would be a soft one):
//   a challenge code in another spelling → the canonical `/join/<CODE>`;
//   a player of the accepted game (creator or accepter) → `/game/<ref>`;
//   a legacy cuid: the member gate the middleware applied before (signed out → `/sign-in?redirect_url=/join/<cuid>`,
//     not onboarded → onboarding, not a member → pricing), via requireMemberPage;
//   a legacy cuid with `play-hub-v3` on and a started or finished game → `/game/<ref>`.
import { notFound, redirect } from "next/navigation";
import { acceptPageState } from "@repo/domain/play/challengeState";
import { requireMemberPage } from "@/lib/auth/require-member-page";
import { getViewer } from "@/lib/auth/viewer";
import { getChallengeRecord } from "@/lib/data/challenges";
import { getFlags } from "@/lib/flags";
import { legacyJoinGame } from "./legacy";
import { joinTargetOf } from "./dispatch";

export default async function JoinCodeLayout({ children, params }: { children: React.ReactNode; params: Promise<{ code: string }> }) {
  const { code: segment } = await params;
  const target = joinTargetOf(segment);
  // Neither a code nor a game link: HTTP 404 before loading.tsx streams. A layout's notFound() is caught by the PARENT
  // segment's boundary, so `join/not-found.tsx` renders the same "This Game Doesn't Exist" card (without it the
  // site-wide 404 showed under this page's title: verify-1 UI #2).
  if (target.kind === "none") notFound();

  if (target.kind === "challenge") {
    if (!target.canonical) redirect(`/join/${target.code}`);
    const [viewer, record] = await Promise.all([getViewer(), getChallengeRecord(target.code)]);
    if (viewer && record) {
      const decision = acceptPageState(
        { publicStatus: record.dto.status, creatorId: record.creatorId, acceptedById: record.acceptedById, gameRef: record.dto.gameRef },
        { id: String(viewer.id), member: viewer.entitlement.member },
      );
      if (decision.kind === "game") redirect(`/game/${decision.gameRef}`);
    }
    return children;
  }

  // The member gate the middleware applied to the legacy page (sign-in, onboarding, pricing with redirect_url).
  const viewer = await requireMemberPage({ returnTo: `/join/${target.ref}` });
  const flags = await getFlags(viewer);
  if (flags["play-hub-v3"]) {
    const game = await legacyJoinGame(target.ref);
    if (game && (game.status === "IN_PROGRESS" || game.status === "COMPLETED")) redirect(`/game/${target.ref}`);
  }
  return children;
}
