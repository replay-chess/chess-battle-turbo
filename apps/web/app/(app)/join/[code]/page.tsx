// `/join/[code]`: the challenge accept page (phase-09 plan §4.5 signed in, §4.6 signed out, §5.3 accept row, §7.6).
// Public (route class), dynamic RSC; the shell is chosen by session (the (app) layout: members get the app shell, everyone
// else gets this page's own one-viewport stage under the marketing header). First paint: the viewer (Clerk verifies the
// cookie; the DB viewer read only when signed in) + the cached public projection (`getChallengeRecord`: Next's data cache,
// 10 s, tag `challenge:<code>`, 0 DB warm). The state is decided here, outside the cache (`acceptPageState`). No client
// fetch on load. A legacy cuid keeps today's flow while `play-hub-v3` is off.
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { challengeImagePath } from "@repo/contracts/http/play-paths";
import { acceptPageState, type ServerAcceptState } from "@repo/domain/play/challengeState";
import { ChallengeAcceptScreen } from "@/features/play/challenge/ChallengeAcceptScreen";
import { acceptBody, joinPageTitle, tcTitle } from "@/features/play/challenge/challenge-copy";
import { LegacyJoinLoader } from "@/features/play/legacy/LegacyJoinLoader";
import { getViewer } from "@/lib/auth/viewer";
import { reasonFor } from "@/lib/auth/membership";
import { getChallengeRecord } from "@/lib/data/challenges";
import { getFlags } from "@/lib/flags";
import { pairCapsThisLink } from "@/lib/play/pair-cap.server";
import { appUrl } from "@/lib/site-url";
import { joinTargetOf } from "./dispatch";
import { framed, viewerCard } from "./frame";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ code: string }> };

/** The unknown-code / bad-format title (the card reads "This Game Doesn't Exist"). */
const UNAVAILABLE_TITLE = "This Game Doesn’t Exist · ReplayChess";

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const target = joinTargetOf((await params).code);
  const robots = { index: false, follow: false };
  // `<meta name="referrer" content="no-referrer">`: the code never leaves in a Referer. The next.config.js header does
  // not reach these middleware-handled pages (they answered strict-origin-when-cross-origin; verify-1 security F1).
  const referrer = "no-referrer" as const;
  // Absolute titles (the root template would append "| ReplayChess" again: verify-1 UI #11); no exclamation mark (DS).
  if (target.kind === "none") return { title: { absolute: UNAVAILABLE_TITLE }, robots, referrer };
  if (target.kind !== "challenge") return { title: { absolute: "You’ve Been Challenged · ReplayChess" }, robots, referrer };
  const record = await getChallengeRecord(target.code);
  if (!record) return { title: { absolute: UNAVAILABLE_TITLE }, robots, referrer };
  const title = joinPageTitle(record.dto);
  // A dead link's tab says what the card says, and shares no details (§4.5: the reason is never shown).
  if (record.dto.status !== "open") return { title: { absolute: title }, robots, referrer };
  const description = `${tcTitle(record.dto.tc)} · ${acceptBody(record.dto)}`.slice(0, 200);
  const image = appUrl(challengeImagePath(target.code));
  return {
    title: { absolute: title },
    description,
    robots,
    referrer,
    openGraph: { title, description, url: appUrl(`/join/${target.code}`), type: "website", images: [{ url: image, width: 1200, height: 630, alt: title }] },
    twitter: { card: "summary_large_image", title, description, images: [image] },
  };
}

export default async function JoinPage({ params }: Params) {
  const target = joinTargetOf((await params).code);
  if (target.kind === "none") notFound();
  const viewer = await getViewer();

  if (target.kind === "legacy") {
    const flags = await getFlags(viewer);
    if (!flags["play-hub-v3"]) return <LegacyJoinLoader gameReferenceId={target.ref} />;
    // Flag on: a legacy invite can no longer be joined here (started or finished ones were redirected by the layout).
    return framed(viewer, `/join/${target.ref}`, <ChallengeAcceptScreen code={target.ref} dto={null} state="unavailable" viewer={null} legacy />);
  }

  const record = await getChallengeRecord(target.code);
  const decision = acceptPageState(
    record ? { publicStatus: record.dto.status, creatorId: record.creatorId, acceptedById: record.acceptedById, gameRef: record.dto.gameRef } : null,
    viewer ? { id: String(viewer.id), member: viewer.entitlement.member } : null,
  );
  // The layout redirected the players of an accepted game; anything else is a state.
  const state: ServerAcceptState = decision.kind === "state" ? decision.state : "already_started";
  const pool = record ? (record.dto.tc.group.toUpperCase() as "BULLET" | "BLITZ" | "RAPID") : "BLITZ";
  // fix-r3: a rated link this pair cannot play rated today says so before the click (one statement, rated links only).
  const pairCapped = !!record && !!viewer && record.dto.rated && (state === "default" || state === "paywalled") && (await pairCapsThisLink(viewer.id, record.creatorId));
  const screen = (
    <ChallengeAcceptScreen
      code={target.code}
      dto={record?.dto ?? null}
      state={state}
      viewer={viewer ? viewerCard(viewer, pool) : null}
      pairCapped={pairCapped}
      paywall={
        state === "paywalled" && viewer
          ? { reason: reasonFor(viewer), price: { priceCents: viewer.entitlement.priceCents, interval: viewer.entitlement.interval }, onboarded: viewer.user.onboarded }
          : null
      }
    />
  );
  return framed(viewer, `/join/${target.code}`, screen);
}
