// What the legacy `/api/tournament/*` routes may do with a tournament row while they still exist (interface check D-A:
// they stay as the flags-off branch until both P12 flags reach 100 %, then the P12 deletion PR removes them). Verify-1
// security finding 1: they read and wrote the same rows as the v3 arena with none of its rules (invite code,
// participantCount, joinSeq/joinOrder, finalize), so a flags-off or anonymous caller could list invite-only arenas,
// join them without the code, exceed the cap, and make an arena impossible to finalize. The rule:
//
//   hidden  visibility INVITE (only ever created by ADM-8b): every legacy route answers 404 "Tournament not found",
//           exactly as for an unknown ref; the legacy list leaves them out.
//   arena   a slug is set (created by ADM-8b, or given one by backfill B7): the v3 engine owns the row's lifecycle,
//           pairing and counters, so legacy reads answer (read-only, never the auto-complete write) and every legacy
//           write (join, find-match, cancel-search, start, end) answers 409 `arena_managed`; the member plays it on
//           the v3 pages (`tournaments-v3`).
//   legacy  no slug, PUBLIC: a pre-P12 row the engine never touches (D-E); the legacy routes behave as before.
//
// The refusal never tells the member to reload into the new arena: with `tournaments-v3` off (before the flag goes on,
// or a rollback after B7 slugged every legacy row) `/t/*` is not served and a reload lands on the same legacy page
// (verify-1-cycle-2 plan 1). The flag is per viewer (PostHog), which these legacy routes do not read, so one message
// fits both states. The arena engine owns the row either way (the socket runs every slugged ACTIVE row from INT-9,
// which is not flag-gated), so the legacy routes never write it; the rollback rule is D-P12-30 (run B7 in the flag's
// go-live window; roll back by cancelling live arenas, not by turning the flag off).
//
// Pure (no Next, no Prisma), so the rule is unit-tested; the routes answer with legacyRefusal().
export type LegacyAccess = "legacy" | "arena" | "hidden";

export function legacyAccessOf(row: { slug: string | null; visibility: string }): LegacyAccess {
  if (row.visibility !== "PUBLIC") return "hidden";
  return row.slug === null ? "legacy" : "arena";
}

export const ARENA_MANAGED = "arena_managed";
export const ARENA_MANAGED_MESSAGE = "This tournament now runs in the new arena, so it can't be joined or played from this page.";

/** The status and body a legacy route answers for a row it may not act on; null when it may. */
export function legacyRefusal(access: LegacyAccess, write: boolean): { status: 404 | 409; body: { error: string; reason?: string } } | null {
  if (access === "hidden") return { status: 404, body: { error: "Tournament not found" } };
  if (access === "arena" && write) return { status: 409, body: { error: ARENA_MANAGED_MESSAGE, reason: ARENA_MANAGED } };
  return null;
}
