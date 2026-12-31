// `/play/online` gate (phase-09 plan §4.2, §5.3 queue row, §7.6; interface check §0.1, §0.3): `play-hub-v3` (404 while
// off: the dev site stays as today), the params (invalid → the hub's Online tab), P1's member gate with this page as
// the return path, and a live game (→ the game). All here, before loading.tsx streams, so every redirect is a real HTTP
// redirect (P2 FIX-A). Layouts get no searchParams: the query comes from middleware's `x-rc-pathname` (path + search);
// the page checks the params again for the rare request without it. Then the realtime boot with a token minted in this
// render (the `r` rating claim: the flag is on here), so the first connect needs no GET /api/socket-token.
import type { Metadata } from "next";
import { auth } from "@clerk/nextjs/server";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { parseQueueParams, queueHref } from "@/features/play/queue/queue-machine";
import { serverBuildId } from "@/lib/api/context";
import { PATHNAME_HEADER, requireMemberPage } from "@/lib/auth/require-member-page";
import { getViewer, type Viewer } from "@/lib/auth/viewer";
import { getLiveGameFor } from "@/lib/data/play";
import { getFlags } from "@/lib/flags";
import { logger } from "@/lib/logger";
import { RealtimeBoot } from "@/lib/realtime/RealtimeBoot";
import type { SocketToken } from "@/lib/realtime/connection";
import { entFromSessionClaims, mintSocketTokenForViewer, socketRatingClaim, SocketTokenConfigError } from "@/lib/socket-token";

export const metadata: Metadata = { title: "Find an Opponent", robots: { index: false, follow: false } };

async function mintToken(viewer: Viewer, flags: Readonly<Record<string, boolean>>): Promise<SocketToken | null> {
  try {
    const nowMs = Date.now();
    const { sessionClaims } = await auth();
    const ent = entFromSessionClaims((sessionClaims as { md?: unknown } | null)?.md, nowMs);
    const { token, expiresAt } = mintSocketTokenForViewer(viewer, { nowMs, ent, ratings: await socketRatingClaim(viewer, flags) });
    return { token, expiresAt };
  } catch (err) {
    if (!(err instanceof SocketTokenConfigError)) throw err;
    logger.error(`play/online layout: cannot mint a socket token (${err.message}); the client will fetch one`);
    return null;
  }
}

export default async function OnlineLayout({ children }: { children: React.ReactNode }) {
  const flags = await getFlags(await getViewer());
  if (!flags["play-hub-v3"]) notFound();
  const path = (await headers()).get(PATHNAME_HEADER);
  let returnTo = "/play/online";
  if (path) {
    const params = parseQueueParams(new URL(path, "http://local").searchParams);
    if (!params) redirect("/play?tab=online");
    returnTo = queueHref(params);
  }
  const viewer = await requireMemberPage({ returnTo });
  const live = await getLiveGameFor(viewer);
  if (live) redirect(`/game/${live.ref}`);
  return (
    <>
      <RealtimeBoot token={await mintToken(viewer, flags)} buildId={serverBuildId()} />
      {children}
    </>
  );
}
