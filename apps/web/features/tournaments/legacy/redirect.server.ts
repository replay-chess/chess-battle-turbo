// Where a pre-P12 tournament URL goes once `tournaments-v3` is on (phase-12 plan §4.0 redirects table; interface check
// D-A: page-level `redirect()` inside the legacy pages, never route handlers at those URLs):
//   /tournament/:ref         → /t/<slug>                                  (`referenceId`; unknown → /tournaments)
//   /join-tournament/:code   → /t/<slug>/join?c=<inviteCode>&i=<tag>      (the short invite code first, else the legacy
//                                                                         `referenceId` of old TournamentShareModal links)
// A row without a slug (a legacy tournament B7 has not backfilled yet) returns `legacy`: the caller keeps today's page.
// The room target already applies the room's status router (finished → `/t/<slug>/results`, cancelled → the list), so a
// legacy URL is ONE redirect, never a chain (Phase 13 merge: the launch's URL parity check counts hops; after B7 every
// migrated tournament is finished, and `/tournament/<ref>` → `/t/<slug>` → `/t/<slug>/results` was two).
import "server-only";
import { Prisma } from "@repo/db";
import { isInviteCode, normalizeInviteCode, tournamentJoinPath, tournamentPath } from "@repo/contracts/http/tournaments.plain";
import { tournamentDb } from "@/lib/data/tournaments";
import { roomRedirect } from "../routing";

export type LegacyTarget = { kind: "redirect"; to: string } | { kind: "legacy" };
/**
 * `/join-tournament/<code>` adds `not_found`: an unknown or malformed code renders the join card's designed `not_found`
 * state in place ("This invite doesn't lead anywhere", plan §4.2), not a bounce to the list (INTEGRATE-FULL, owner
 * test row 10; regression: bad-invite-not-found).
 */
export type LegacyJoinTarget = LegacyTarget | { kind: "not_found" };

type Row = { slug: string | null; code: string | null; status?: string };

const REF = /^[A-Za-z0-9_-]{1,64}$/;

/** `/tournament/:ref` with the flag on. */
export async function legacyRoomTarget(ref: string): Promise<LegacyTarget> {
  if (!REF.test(ref)) return { kind: "redirect", to: "/tournaments" };
  const db = await tournamentDb();
  const rows = await db.$queryRaw<Row[]>(Prisma.sql`SELECT slug, "inviteCode" AS code, status::text AS status FROM tournaments WHERE "referenceId" = ${ref}`);
  const row = rows[0];
  if (!row) return { kind: "redirect", to: "/tournaments" };
  if (!row.slug) return { kind: "legacy" };
  // Only the stored status settles a room (derivePhase: COMPLETED → finished, CANCELLED → cancelled; every other
  // phase stays on the room), so the row read above is enough.
  const settled = row.status === "COMPLETED" ? roomRedirect(row.slug, "finished") : row.status === "CANCELLED" ? roomRedirect(row.slug, "cancelled") : null;
  return { kind: "redirect", to: settled ?? tournamentPath(row.slug) };
}

/** `/join-tournament/:code` with the flag on; `tag` is the link's `i` (kept: it names the inviter). */
export async function legacyJoinTarget(codeOrRef: string, tag: string | null): Promise<LegacyJoinTarget> {
  const asCode = normalizeInviteCode(codeOrRef);
  const code = isInviteCode(asCode) ? asCode : null;
  const ref = REF.test(codeOrRef) ? codeOrRef : null;
  if (!code && !ref) return { kind: "not_found" };
  const db = await tournamentDb();
  // The invite code wins over a referenceId that happens to read the same (codes are 8 Crockford characters, refs cuids).
  const rows = await db.$queryRaw<Row[]>(Prisma.sql`
    SELECT slug, "inviteCode" AS code FROM tournaments
     WHERE ${code !== null ? Prisma.sql`"inviteCode" = ${code}` : Prisma.sql`false`}
        OR ${ref !== null ? Prisma.sql`"referenceId" = ${ref}` : Prisma.sql`false`}
     ORDER BY ${code !== null ? Prisma.sql`("inviteCode" = ${code}) DESC NULLS LAST,` : Prisma.empty} id
     LIMIT 1`);
  const row = rows[0];
  if (!row) return { kind: "not_found" };
  if (!row.slug) return { kind: "legacy" };
  return { kind: "redirect", to: tournamentJoinPath(row.slug, row.code, tag) };
}
