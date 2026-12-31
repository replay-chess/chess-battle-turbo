// The coach pages' gate (phase-07 plan §5.2, §5.4, D18, §11.1): signed out → sign-in; not onboarded → onboarding; not a
// member → P1's paywall URL (B26 default: a lapsed member is redirected, the renew sheet only appears in place after a
// 402 mid-session); the `coach` flag off → 404 (every coach route, so the screens do not exist for that viewer yet).
//
// Shared by the layouts of `/coach` and `/review/[ref]/coach` (their redirects and 404s run before the segment's
// loading.tsx streams, so the status code is real: P2 FIX-A, T17) and by both pages (soft navigations skip layouts;
// getViewer() and getFlags() are cache()'d, so the second call costs nothing). The return path is the full URL with its
// query (`x-rc-pathname` from middleware), so sign-in comes back to the same ply and question.
import "server-only";
import { notFound } from "next/navigation";
import { auth } from "@clerk/nextjs/server";
import { requireMemberPage } from "@/lib/auth/require-member-page";
import type { Viewer } from "@/lib/auth/viewer";
import { getFlags, type FlagValues } from "@/lib/flags";
import { logger } from "@/lib/logger";
import type { SocketToken } from "@/lib/realtime/connection";
import { entFromSessionClaims, mintSocketTokenForViewer, SocketTokenConfigError } from "@/lib/socket-token";

export async function coachGate(): Promise<{ viewer: Viewer; flags: FlagValues }> {
  const viewer = await requireMemberPage();
  const flags = await getFlags(viewer);
  if (flags.coach !== true) notFound();
  return { viewer, flags };
}

/**
 * A socket token minted in this render, so `/coach`'s user-room listeners (`entitlement:changed` → the renew sheet,
 * `analysis:done`) need no GET /api/socket-token. Null when it cannot be minted here: the client fetches one.
 */
export async function coachSocketToken(viewer: Viewer): Promise<SocketToken | null> {
  try {
    const nowMs = Date.now();
    const { sessionClaims } = await auth();
    const ent = entFromSessionClaims((sessionClaims as { md?: unknown } | null)?.md, nowMs);
    const { token, expiresAt } = mintSocketTokenForViewer(viewer, { nowMs, ent });
    return { token, expiresAt };
  } catch (err) {
    if (!(err instanceof SocketTokenConfigError)) throw err;
    logger.error(`coach: cannot mint a socket token (${err.message}); the client will fetch one`);
    return null;
  }
}

type SearchParams = Record<string, string | string[] | undefined>;

/** One value of a search param. */
export function one(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

/** `?ply=` as a non-negative integer (the loader clamps it to the game), else undefined (the first key moment). */
export function plyOf(v: string | string[] | undefined): number | undefined {
  const raw = one(v);
  return raw !== undefined && /^\d{1,4}$/.test(raw) ? Number(raw) : undefined;
}

/** The page's `initialQ` / `from` / `explain` from the URL (§4.2.1). */
export function coachParams(sp: SearchParams): { q: string | undefined; from: string | undefined; explain: boolean; ply: number | undefined } {
  const q = one(sp.q)?.trim();
  return { q: q ? q : undefined, from: one(sp.from), explain: one(sp.explain) === "1", ply: plyOf(sp.ply) };
}
