// `/play` (phase-09 plan §4.1, §5.3 hub row, §7.6). Member page (route class; `requireMemberPage` again here, soft
// navigations skip the middleware's fast path). With `play-hub-v3` off for the viewer it renders the pre-P9 page
// unchanged (`LegacyPlayPage`, loaded on demand); with it on, the v3 hub: first paint from the server (practice positions through the
// P8 seam, the live-game check, the remembered choices; `loadHub`), a socket token minted in this render (with the
// `r` rating claim; `prefs:updated` and `entitlement:changed` arrive over it) and no client fetch on mount.
import type { Metadata } from "next";
import { after } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { serverBuildId } from "@/lib/api/context";
import { requestNow } from "@/lib/api/now";
import { requireMemberPage } from "@/lib/auth/require-member-page";
import { getViewer, type Viewer } from "@/lib/auth/viewer";
import { capturePlayServerEvent } from "@/lib/data/challenges";
import { getFlags } from "@/lib/flags";
import { logger } from "@/lib/logger";
import { PrefsProvider } from "@/lib/prefs/PrefsProvider";
import { RealtimeBoot } from "@/lib/realtime/RealtimeBoot";
import type { SocketToken } from "@/lib/realtime/connection";
import { createMetadata } from "@/lib/seo";
import { entFromSessionClaims, mintSocketTokenForViewer, socketRatingClaim, SocketTokenConfigError } from "@/lib/socket-token";
import { LegacyPlayLoader } from "@/features/play/legacy/LegacyPlayLoader";
import { loadHub } from "@/features/play/hub/load-hub.server";
import { PlayHub } from "@/features/play/hub/PlayHub";
import { hubSearch, resolveSelection } from "@/features/play/hub/hub-state";

export const metadata: Metadata = createMetadata({
  title: "Play Chess",
  description: "Start a game — quick match, challenge friends, or play against AI on ReplayChess.",
  path: "/play",
});

type SearchParams = Record<string, string | string[] | undefined>;

async function mintToken(viewer: Viewer, flags: Readonly<Record<string, boolean>>): Promise<SocketToken | null> {
  try {
    const nowMs = Date.now();
    const { sessionClaims } = await auth();
    const ent = entFromSessionClaims((sessionClaims as { md?: unknown } | null)?.md, nowMs);
    const { token, expiresAt } = mintSocketTokenForViewer(viewer, { nowMs, ent, ratings: await socketRatingClaim(viewer, flags) });
    return { token, expiresAt };
  } catch (err) {
    if (!(err instanceof SocketTokenConfigError)) throw err;
    logger.error(`play page: cannot mint a socket token (${err.message}); the client will fetch one`);
    return null;
  }
}

export default async function PlayPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const flags = await getFlags(await getViewer());
  if (!flags["play-hub-v3"]) return <LegacyPlayLoader />;

  const params = await searchParams;
  const viewer = await requireMemberPage({ returnTo: "/play" });
  const now = await requestNow();
  const [initial, token] = await Promise.all([loadHub(viewer, flags, params, now), mintToken(viewer, flags)]);
  const tab = resolveSelection(initial.overrides, initial.prefs.play, { positions: initial.positions, legendPoolOn: initial.pod !== null, blitzRating: null }).tab;
  const hasLiveGame = initial.liveGame !== null;
  after(() => capturePlayServerEvent("play_hub_rendered", { tab, has_live_game: hasLiveGame }, viewer.ref));

  return (
    <>
      <RealtimeBoot token={token} buildId={serverBuildId()} />
      <PrefsProvider userRef={viewer.ref} initial={initial.prefs}>
        <PlayHub key={hubSearch(initial.overrides, tab)} initial={initial} />
      </PrefsProvider>
    </>
  );
}
