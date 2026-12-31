// /game/[ref] (P2 plan 5.1): a server component. One query after the viewer (getGameSnapshot, React cache()),
// no client fetch on mount: the board paints from the snapshot in `loading`, then the socket's join ack replaces it.
// Members only, except a player of an IN_PROGRESS game whose membership lapsed mid-game (plan 4.7, 11). Spectators
// see watchable games only; a game the viewer may not see is a 404, so its existence is not leaked.
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getViewer } from "@/lib/auth/viewer";
import { pageGateRedirect } from "@/lib/auth/guards";
import { getFlags } from "@/lib/flags";
import { getGameRead } from "@/lib/games/snapshot.server";
import { withOwnProvisional } from "@/lib/games/displayed-rating";
import { GameScreen } from "@/features/game/screen/GameScreen";
import { SeedRatingResult } from "@/features/game/live/SeedRatingResult";
import { gamePairCapped } from "@/lib/play/pair-cap.server";
import { rawDb } from "@/lib/games/snapshot.server";
import { readFinishedRatings } from "@/lib/play/finished-ratings";
import { prisma } from "@/lib/prisma";
import { resumeGuardScript } from "@/features/game/local/resume-guard";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Game", robots: { index: false, follow: false } };

export default async function GamePage({ params }: { params: Promise<{ ref: string }> }) {
  const { ref } = await params;
  const returnTo = `/game/${ref}`;
  const viewer = await getViewer();
  if (!viewer) redirect(`/sign-in?redirect_url=${encodeURIComponent(returnTo)}`);

  const read = await getGameRead(ref, viewer);
  if (!read) notFound();
  const snapshot = read.snapshot;

  const lapsedLivePlayer = snapshot.you.role === "player" && snapshot.status === "IN_PROGRESS";
  const target = pageGateRedirect(viewer, { returnTo });
  if (target && !(lapsedLivePlayer && viewer.user.onboarded)) redirect(target);
  if (snapshot.you.role === "spectator" && !snapshot.watchable) notFound();

  const flags = await getFlags(viewer);
  // P9 (plan §4.9, §8.8): a finished rated game read after a reload keeps its rating line (stored on game_players).
  const ratings =
    flags["play-hub-v3"] && snapshot.rated && snapshot.status === "COMPLETED" && snapshot.you.role === "player"
      ? await readFinishedRatings(rawDb(prisma), ref)
      : null;
  // fix-r3: a rated pairing the pair cap made casual (a friend challenge or a queue match) says why on both players'
  // screens (one statement, only for a casual human game in progress). fix-r5 F6: a rematch is read the moment it is
  // made, often before both players joined (WAITING_FOR_OPPONENT), so the note depended on who loaded first.
  const pairCapped =
    flags["play-hub-v3"] &&
    (snapshot.mode === "FRIEND" || snapshot.mode === "ONLINE") &&
    !snapshot.rated &&
    (snapshot.status === "IN_PROGRESS" || snapshot.status === "WAITING_FOR_OPPONENT") &&
    snapshot.you.role === "player"
      ? await gamePairCapped(ref)
      : false;
  // fix-r9 item 1: a bot (and legend) game this device is ahead on (a resign or moves the server has not got yet) is
  // hidden until the device's journal is read, so the server's older position never paints (resume-guard.ts).
  const guard = snapshot.mode === "BOT" && snapshot.you.role === "player" && snapshot.status === "IN_PROGRESS";
  return (
    <>
      {guard ? <script dangerouslySetInnerHTML={{ __html: resumeGuardScript(ref, snapshot.rev) }} /> : null}
      {ratings ? <SeedRatingResult gameRef={ref} ratings={ratings} /> : null}
      <GameScreen
        snapshot={flags["play-hub-v3"] ? withOwnProvisional(snapshot, viewer.ratings) : snapshot}
        flags={{ gameV3: flags["game-v3"], liveProtocolV2: flags["live-protocol-v2"] }}
        viewerRef={viewer.ref}
        pairCapped={pairCapped}
        positionSlug={read.row.positionSlug ?? null}
        challengesEnabled={flags["play-hub-v3"]}
      />
    </>
  );
}
