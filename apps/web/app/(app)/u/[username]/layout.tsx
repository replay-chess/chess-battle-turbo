// `/@{username}` signed in: the realtime boot (phase-10 plan §5.2 "Presence", §5.4). The profile screen watches the
// player's presence (`presence:watch` with PLY-7's ticket), refreshes on `profile:updated` and follows `blocks:changed`,
// all on the viewer's user socket: RealtimeBoot gets a token minted in this render (client-data-layer 5.1), so no GET
// /api/socket-token is needed. Signed out (the page redirects to `/p/{u}`) or `account-v3` off (the page 404s): no boot.
// The gate itself stays in page.tsx (no loading.tsx: a notFound() thrown here would skip the segment's not-found.tsx).
import { auth } from "@clerk/nextjs/server";
import { serverBuildId } from "@/lib/api/context";
import { getViewer } from "@/lib/auth/viewer";
import { getFlags } from "@/lib/flags";
import { logger } from "@/lib/logger";
import { RealtimeBoot } from "@/lib/realtime/RealtimeBoot";
import { MarketingFrame } from "@/features/profile/MarketingFrame";
import type { SocketToken } from "@/lib/realtime/connection";
import { entFromSessionClaims, mintSocketTokenForViewer, SocketTokenConfigError } from "@/lib/socket-token";

type Viewer = NonNullable<Awaited<ReturnType<typeof getViewer>>>;

async function mintToken(viewer: Viewer): Promise<SocketToken | null> {
  try {
    const nowMs = Date.now();
    const { sessionClaims } = await auth();
    const ent = entFromSessionClaims((sessionClaims as { md?: unknown } | null)?.md, nowMs);
    const { token, expiresAt } = mintSocketTokenForViewer(viewer, { nowMs, ent });
    return { token, expiresAt };
  } catch (err) {
    if (!(err instanceof SocketTokenConfigError)) throw err;
    logger.error(`player layout: cannot mint a socket token (${err.message}); the client will fetch one`);
    return null;
  }
}

export default async function PlayerLayout({ children }: { children: React.ReactNode }) {
  const viewer = await getViewer();
  const on = viewer ? (await getFlags(viewer))["account-v3"] : false;
  const token = viewer && on ? await mintToken(viewer) : null;
  return (
    <>
      {viewer && on ? <RealtimeBoot token={token} buildId={serverBuildId()} /> : null}
      <MarketingFrame testId="profile-marketing">{children}</MarketingFrame>
    </>
  );
}
