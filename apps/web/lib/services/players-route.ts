// Shared steps of the player routes (phase-10 plan §7.1 PLY-1…8, §7.3; D1, D8). Server-only.
//
// Public routes (PLY-1…6) read no session: the flag is evaluated for `anon`, the per-player tag is added with
// `ctx.cacheTags("player:"+key)` before any answer, a renamed handle answers 308 to the same sub-path under the new
// name, and a PRIVATE target's sub-resources answer 403 `forbidden {reason:"profile_private"}`.
import "server-only";
import { playerCacheTag } from "@repo/contracts/http/players";
import { usernameKeyOf } from "@repo/contracts/http/profile.rules";
import { ApiError } from "@/lib/api/api-error";
import { getPlayerTarget, type PlayerTarget } from "@/lib/data/players";
import { rawDb } from "@/lib/games/snapshot.server";
import { signPresenceTicket } from "@/lib/presence/ticket";
import { prisma } from "@/lib/prisma";
import { socketTokenKeyRing } from "@/lib/socket-token";
import { requireAccountV3 } from "./profile";

export type FoundTarget = Extract<PlayerTarget, { kind: "found" }>;

type PublicCtx = { req: Request; now: Date; params: { username: string }; cacheTags(...tags: string[]): void };

/** `/api/players/{new}{rest}` keeping the query: the 308 target for a renamed handle. */
export function renamedLocation(req: Request, oldUsername: string, newUsername: string): string {
  const url = new URL(req.url);
  const prefix = `/api/players/${encodeURIComponent(oldUsername)}`;
  const rest = url.pathname.toLowerCase().startsWith(prefix.toLowerCase()) ? url.pathname.slice(prefix.length) : "";
  return `/api/players/${encodeURIComponent(newUsername)}${rest}${url.search}`;
}

/** 308 to the new handle (cacheable like the bodies: the redirect is public data too). */
export function permanentRedirect(location: string): Response {
  return new Response(null, { status: 308, headers: { Location: location } });
}

/**
 * The target of a public sub-resource (PLY-2…5): flag (anon), tag, rename → Response 308, missing → 404, PRIVATE →
 * 403 `profile_private` unless `allowPrivate`.
 */
export async function publicTarget(ctx: PublicCtx, opts: { allowPrivate?: boolean } = {}): Promise<FoundTarget | Response> {
  await requireAccountV3(null);
  const key = usernameKeyOf(ctx.params.username);
  ctx.cacheTags(playerCacheTag(key));
  const target = await getPlayerTarget(rawDb(prisma), key, ctx.now);
  if (target.kind === "renamed") return permanentRedirect(renamedLocation(ctx.req, ctx.params.username, target.username));
  if (target.kind === "missing") throw new ApiError("not_found", { message: "No player with that username." });
  if (target.visibility === "PRIVATE" && !opts.allowPrivate) {
    throw new ApiError("forbidden", { message: "This profile is private.", details: { reason: "profile_private" } });
  }
  return target;
}

/** A presence ticket for watcher → target (D8), or null when no socket key ring is configured. */
export function presenceTicketFor(watcherRef: string, targetRef: string, now: Date): string | null {
  const keys = socketTokenKeyRing();
  if (!keys || !keys.ring.signingKid) return null;
  try {
    return signPresenceTicket({ watcher: watcherRef, target: targetRef, now }, keys.ring);
  } catch {
    return null;
  }
}
