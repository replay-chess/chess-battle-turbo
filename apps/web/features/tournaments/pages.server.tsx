// What the v3 tournament pages share on the server (phase-12 plan §4.0, §5.2-5.6; interface check D-A, D-P12-11):
//
//   tournamentsV3For(viewer)  the `tournaments-v3` flag for this request (P1 getFlags, per-request cache): the v3 pages
//                             `notFound()` and the legacy pages render as before while it is off
//   tournamentViewerOf(v)     the screens' viewer (D12-9: reading is open, joining needs membership): signed out,
//                             member, trial-eligible non-member, or lapsed (trial used) — from the trial-ledger-aware
//                             viewer the (app) layout seeds `qk.me()` with, so the server and the client agree
//   TournamentFrame           the chrome: members get the app shell from (app)/layout.tsx; everyone else (signed out,
//                             signed-in non-members) gets the marketing header above a ViewportStage, so the screens
//                             stay one-viewport pages (lock mode) in both chromes
//   tournamentSocketToken(v)  a socket token minted in this render (P2 pattern: no GET /api/socket-token on a hard load)
//   publicInviteCode(slug)    the code a public tournament's join page reads TOU-12 with when the URL carries no `c`
//                             (§5.3 step 1: "falls back to slug for public tournaments without a code")
// The pure parts (the viewer kind, the status router) are in ./routing.ts and re-exported here.
import "server-only";
import { Prisma } from "@repo/db";
import { auth } from "@clerk/nextjs/server";
import { ViewportStage } from "@/components/layout/ViewportStage";
import { MarketingTopNav } from "@/components/learn/LearnTopNav";
import { getViewer, type Viewer } from "@/lib/auth/viewer";
import { ledgerAwareViewer } from "@/lib/billing/ledger-viewer";
import { tournamentDb } from "@/lib/data/tournaments";
import { getFlags } from "@/lib/flags";
import { logger } from "@/lib/logger";
import type { SocketToken } from "@/lib/realtime/connection";
import { chromeModeFor, getShellSession } from "@/lib/shell/get-shell-session";
import { entFromSessionClaims, mintSocketTokenForViewer, SocketTokenConfigError } from "@/lib/socket-token";
import { viewerKindOf } from "./routing";
import type { TournamentViewer } from "./screens/types";

export { resultsRedirect, roomRedirect, viewerKindOf } from "./routing";

export const TOURNAMENTS_V3 = "tournaments-v3" as const;

export async function tournamentsV3For(viewer: Viewer | null): Promise<boolean> {
  return (await getFlags(viewer))[TOURNAMENTS_V3] === true;
}

export async function tournamentViewerOf(viewer: Viewer | null): Promise<TournamentViewer> {
  if (!viewer) return { kind: "signed_out", ref: null, timeZone: null };
  const v = await ledgerAwareViewer(viewer);
  return { kind: viewerKindOf(v), ref: v.ref, timeZone: v.user.timeZone ?? null };
}

/** In the app shell the (app) layout already gives the stage; otherwise the marketing header above our own stage. */
export async function TournamentFrame({ children }: { children: React.ReactNode }) {
  const [session, viewer] = await Promise.all([getShellSession(), getViewer()]);
  if (chromeModeFor(session, await getFlags(viewer)) === "shell") return <>{children}</>;
  return (
    <ViewportStage topbarAlways topbar={<MarketingTopNav className="tabbar:h-12" />} className="tabbar:[--topbar:48px]" data-testid="tournament-marketing">
      {children}
    </ViewportStage>
  );
}

export async function tournamentSocketToken(viewer: Viewer | null): Promise<SocketToken | null> {
  if (!viewer) return null;
  try {
    const nowMs = Date.now();
    const { sessionClaims } = await auth();
    const ent = entFromSessionClaims((sessionClaims as { md?: unknown } | null)?.md, nowMs);
    const { token, expiresAt } = mintSocketTokenForViewer(viewer, { nowMs, ent });
    return { token, expiresAt };
  } catch (err) {
    if (!(err instanceof SocketTokenConfigError)) throw err;
    logger.error(`tournament page: cannot mint a socket token (${err.message}); the client will fetch one`);
    return null;
  }
}

/** A PUBLIC tournament's own invite code (never an invite-only one: those need the code in the link). */
export async function publicInviteCode(slug: string): Promise<string | null> {
  const db = await tournamentDb();
  const rows = await db.$queryRaw<{ code: string | null }[]>(Prisma.sql`
    SELECT "inviteCode" AS code FROM tournaments WHERE slug = ${slug} AND visibility = 'PUBLIC'::"TournamentVisibility"`);
  return rows[0]?.code ?? null;
}
