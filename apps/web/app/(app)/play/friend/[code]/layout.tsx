// `/play/friend/[code]` gate (phase-09 plan §4.4, §7.6, §11.1): `play-hub-v3` (404 while off: the dev site stays as
// today), then P1's member gate with this page as the return path, then the creator check (someone else's link →
// `/join/<code>`; an accepted one → the game) — outside loading.tsx, so the redirects are real HTTP redirects (P2 FIX-A).
import type { Metadata } from "next";
import { auth } from "@clerk/nextjs/server";
import { notFound, redirect } from "next/navigation";
import { challengeJoinPath } from "@repo/contracts/http/play-paths";
import { requireMemberPage } from "@/lib/auth/require-member-page";
import { getViewer } from "@/lib/auth/viewer";
import { challengeCodeOf, getChallengeForCreator } from "@/lib/data/challenges";
import { getFlags } from "@/lib/flags";
import { serverBuildId } from "@/lib/api/context";
import type { Viewer } from "@/lib/auth/viewer";
import { logger } from "@/lib/logger";
import { RealtimeBoot } from "@/lib/realtime/RealtimeBoot";
import type { SocketToken } from "@/lib/realtime/connection";
import { entFromSessionClaims, mintSocketTokenForViewer, socketRatingClaim, SocketTokenConfigError } from "@/lib/socket-token";

export const metadata: Metadata = { title: "Challenge a Friend", robots: { index: false, follow: false }, referrer: "no-referrer" };

/**
 * The share page listens on the user room (`challenge:accepted` / `declined`): a token minted in this render, with the
 * `r` rating claim (the flag is on here), as `GET /api/socket-token` would mint it.
 */
async function mintToken(viewer: Viewer, flags: Readonly<Record<string, boolean>>): Promise<SocketToken | null> {
  try {
    const nowMs = Date.now();
    const { sessionClaims } = await auth();
    const ent = entFromSessionClaims((sessionClaims as { md?: unknown } | null)?.md, nowMs);
    const { token, expiresAt } = mintSocketTokenForViewer(viewer, { nowMs, ent, ratings: await socketRatingClaim(viewer, flags) });
    return { token, expiresAt };
  } catch (err) {
    if (!(err instanceof SocketTokenConfigError)) throw err;
    logger.error(`play/friend layout: cannot mint a socket token (${err.message}); the client will fetch one`);
    return null;
  }
}

export default async function FriendCodeLayout({ children, params }: { children: React.ReactNode; params: Promise<{ code: string }> }) {
  const { code } = await params;
  const flags = await getFlags(await getViewer());
  if (!flags["play-hub-v3"]) notFound();
  const viewer = await requireMemberPage({ returnTo: `/play/friend/${encodeURIComponent(code)}` });
  const canonical = challengeCodeOf(code);
  if (!canonical) notFound();
  // Not the creator → the invitee's page; accepted → the game (both before the skeleton streams).
  const record = await getChallengeForCreator(viewer.id, canonical);
  if (record === "not_creator") redirect(challengeJoinPath(canonical));
  if (record && record.dto.status === "accepted" && record.dto.gameRef) redirect(`/game/${record.dto.gameRef}`);
  return (
    <>
      <RealtimeBoot token={await mintToken(viewer, flags)} buildId={serverBuildId()} />
      {children}
    </>
  );
}
