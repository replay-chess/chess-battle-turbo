// Join and leave (phase-12 plan §7.2 TOU-4a / TOU-4b, §11.3 "Capacity and double join", D12-13; fixes ADB §8.6 and
// AA F-24). One interactive transaction each, on the caller's clock (`ctx.now`, so `x-rc-now` drives the late-entry
// boundary in tests):
//
// Join
//   1. The conditional UPDATE of the tournament row: +1 participant, +1 join counter, with every rule in its WHERE
//      (LOBBY, or ACTIVE before `lateJoinUntil`; below the cap; public, or the exact invite code). It takes the row lock,
//      so concurrent joins serialise and `joinSeq` (the participant's `joinOrder`) is unique and equals commit order.
//      0 rows → one read in the same transaction decides the answer (404 / 403 invite_required / 409 tournament_full /
//      409 registration_closed, or "already in" when the member's row exists).
//   2. INSERT … ON CONFLICT (tournamentId, userId) DO NOTHING, returning the seed (rating at join desc, then join
//      order) from the same statement. No row → the member was already in: the transaction is rolled back (both
//      increments undone) and the caller answers 200 with the existing state.
//   3. LOBBY only, with P10: the start reminder row (./reminders.ts) through the writer the web passes in.
// Leave (LOBBY only; during the arena 409 already_started; deleting twice is a no-op)
//   DELETE the row (conditional on LOBBY), −1 participant (never below 0; `joinSeq` is not decremented), the member's
//   reminder skipped.
import { randomBytes } from "node:crypto";
import { Prisma } from "@repo/db";
import type { SqlClient } from "@repo/db/live";
import { msOf, utcTs } from "./dto";
import { dropReminderSql, reminderDedupeKey, wantsReminder, type ReminderWriter } from "./reminders";

/** Prisma's interactive transaction, as much as the use cases need (the web wraps the client with rawDb). */
export interface TransactionRunner {
  $transaction<T>(fn: (tx: SqlClient) => Promise<T>, options?: { maxWait?: number; timeout?: number }): Promise<T>;
}

export const JOIN_TX_OPTIONS = { maxWait: 5_000, timeout: 10_000 } as const;

/** A cuid-shaped participant ref (`c` + 24 base36): raw SQL has no Prisma `@default(cuid())`. */
export function newParticipantRef(nowMs: number = Date.now()): string {
  const time = nowMs.toString(36).padStart(8, "0").slice(-8);
  let random = "";
  for (const b of randomBytes(16)) random += (b % 36).toString(36);
  return `c${time}${random}`;
}

export interface JoinInput {
  slug: string;
  userId: bigint;
  userRef: string;
  /**
   * The account name, the snapshot's fallback (≤ 40). The stored snapshot is the name the member shows: P10's
   * `users."displayName"` when set (read in the INSERT), else this one, so a deletion never reveals a name the member
   * had hidden behind a display name (verify-2 security 3).
   */
  name: string;
  /**
   * The effective rating at join (the seed) in the tournament's pool, given its clock (the caller read every pool of
   * the member in one statement before the transaction, P9 `getEffectiveRatings`); null when unknown.
   */
  ratingFor: (clock: { initialSeconds: number; incrementSeconds: number }) => number | null;
  /** Normalised invite code, or null. */
  inviteCode: string | null;
  now: Date;
}

export interface JoinedTournament {
  id: bigint;
  ref: string;
  slug: string;
  name: string;
  status: "LOBBY" | "ACTIVE";
  startsAt: Date;
  visibility: "PUBLIC" | "INVITE";
  count: number;
}

export type JoinRefusal =
  | { code: "not_found" }
  | { code: "forbidden"; reason: "invite_required" }
  | { code: "conflict"; reason: "tournament_full" | "registration_closed" };

export type JoinOutcome =
  | { kind: "joined"; tournament: JoinedTournament; joinOrder: number; seed: number; reminderAt: Date | null }
  | { kind: "already" }
  | { kind: "refused"; refusal: JoinRefusal };

export interface JoinDeps {
  /** P10's reminder writer (absent: no reminder row, e.g. the member's `account-v3` is off). */
  reminder?: ReminderWriter;
}

class AlreadyJoined extends Error {
  constructor() {
    super("already joined");
    this.name = "AlreadyJoined";
  }
}

export function joinUpdateSql(slug: string, inviteCode: string | null, now: Date): Prisma.Sql {
  return Prisma.sql`
    UPDATE tournaments SET "participantCount" = "participantCount" + 1, "joinSeq" = "joinSeq" + 1, "updatedAt" = ${utcTs(now)}
     WHERE slug = ${slug}
       AND (status = 'LOBBY' OR (status = 'ACTIVE' AND "lateJoinUntil" IS NOT NULL AND ${utcTs(now)} < "lateJoinUntil"))
       AND ("maxParticipants" IS NULL OR "participantCount" < "maxParticipants")
       AND (visibility = 'PUBLIC' OR ("inviteCode" IS NOT NULL AND "inviteCode" = ${inviteCode}::text))
    RETURNING id, "referenceId" AS ref, slug, name, status::text AS status, "joinSeq", "participantCount",
              visibility::text AS visibility, (extract(epoch FROM "scheduledStartAt") * 1000)::float8 AS "startsAtMs",
              "initialTimeSeconds" AS "initialSeconds", "incrementSeconds"`;
}

export function joinInsertSql(
  input: Pick<JoinInput, "userId" | "name" | "now">,
  rawRating: number | null,
  tournamentId: bigint,
  joinOrder: number,
  ref: string,
): Prisma.Sql {
  const rating = rawRating === null ? null : Math.max(0, Math.min(32_767, Math.round(rawRating)));
  const name = input.name.trim().slice(0, 40) || null;
  return Prisma.sql`
    INSERT INTO tournament_participants ("referenceId", "tournamentId", "userId", "ratingAtJoin", "displayName", "joinOrder",
                                         "joinedAt", "updatedAt")
    VALUES (${ref}, ${tournamentId}::bigint, ${input.userId}::bigint, ${rating}::smallint,
            COALESCE((SELECT left(NULLIF(btrim(u."displayName"), ''), 40) FROM users u WHERE u.id = ${input.userId}::bigint),
                     ${name}::varchar(40))::varchar(40),
            ${joinOrder}::int, ${utcTs(input.now)}, ${utcTs(input.now)})
    ON CONFLICT ("tournamentId", "userId") DO NOTHING
    RETURNING id, (
      SELECT count(*)::int + 1 FROM tournament_participants q
       WHERE q."tournamentId" = ${tournamentId}::bigint AND q."withdrawnAt" IS NULL
         AND CASE WHEN ${rating}::int IS NULL
                  THEN q."ratingAtJoin" IS NOT NULL OR q."joinOrder" < ${joinOrder}::int
                  ELSE q."ratingAtJoin" > ${rating}::int OR (q."ratingAtJoin" = ${rating}::int AND q."joinOrder" < ${joinOrder}::int)
             END) AS seed`;
}

export function joinRefusalSql(slug: string, userId: bigint, inviteCode: string | null): Prisma.Sql {
  return Prisma.sql`
    SELECT t.status::text AS status, t.visibility::text AS visibility,
           (t."inviteCode" IS NOT NULL AND t."inviteCode" = ${inviteCode}::text) AS "codeOk",
           t."maxParticipants" AS cap, t."participantCount" AS players,
           EXISTS (SELECT 1 FROM tournament_participants p WHERE p."tournamentId" = t.id AND p."userId" = ${userId}::bigint) AS joined
      FROM tournaments t WHERE t.slug = ${slug}`;
}

/** The answer when the conditional UPDATE matched nothing (exported for the unit test). */
export function refusalOf(
  row: { status: string; visibility: string; codeOk: boolean; cap: number | null; players: number; joined: boolean } | undefined,
): JoinOutcome {
  if (!row) return { kind: "refused", refusal: { code: "not_found" } };
  if (row.joined) return { kind: "already" };
  if (row.status === "CANCELLED") return { kind: "refused", refusal: { code: "not_found" } };
  if (row.visibility === "INVITE" && !row.codeOk) return { kind: "refused", refusal: { code: "forbidden", reason: "invite_required" } };
  if (row.cap !== null && row.players >= row.cap && (row.status === "LOBBY" || row.status === "ACTIVE")) {
    return { kind: "refused", refusal: { code: "conflict", reason: "tournament_full" } };
  }
  return { kind: "refused", refusal: { code: "conflict", reason: "registration_closed" } };
}

export async function joinTournament(db: TransactionRunner, input: JoinInput, deps: JoinDeps = {}): Promise<JoinOutcome> {
  try {
    return await db.$transaction(async (tx) => {
      const updated = await tx.$queryRaw<
        {
          id: bigint;
          ref: string;
          slug: string;
          name: string;
          status: string;
          joinSeq: number;
          participantCount: number;
          visibility: string;
          startsAtMs: unknown;
          initialSeconds: number;
          incrementSeconds: number;
        }[]
      >(joinUpdateSql(input.slug, input.inviteCode, input.now));
      const t = updated[0];
      if (!t) {
        const rows = await tx.$queryRaw<Parameters<typeof refusalOf>[0][]>(joinRefusalSql(input.slug, input.userId, input.inviteCode));
        return refusalOf(rows[0]);
      }
      const tournamentId = BigInt(t.id);
      const joinOrder = Number(t.joinSeq);
      const inserted = await tx.$queryRaw<{ id: bigint; seed: number }[]>(
        joinInsertSql(
          input,
          input.ratingFor({ initialSeconds: Number(t.initialSeconds), incrementSeconds: Number(t.incrementSeconds) }),
          tournamentId,
          joinOrder,
          newParticipantRef(input.now.getTime()),
        ),
      );
      if (!inserted[0]) throw new AlreadyJoined();
      const startsAt = new Date(msOf(t.startsAtMs) ?? input.now.getTime());
      const status = t.status === "ACTIVE" ? "ACTIVE" : "LOBBY";
      let reminderAt: Date | null = null;
      if (status === "LOBBY" && deps.reminder && wantsReminder(startsAt, input.now)) {
        reminderAt = await deps.reminder(tx, {
          userId: input.userId,
          userRef: input.userRef,
          tournamentRef: t.ref,
          slug: t.slug,
          name: t.name,
          startsAt,
          now: input.now,
        });
      }
      return {
        kind: "joined" as const,
        tournament: {
          id: tournamentId,
          ref: t.ref,
          slug: t.slug,
          name: t.name,
          status,
          startsAt,
          visibility: t.visibility === "INVITE" ? "INVITE" : "PUBLIC",
          count: Number(t.participantCount),
        },
        joinOrder,
        seed: Number(inserted[0].seed),
        reminderAt,
      };
    }, JOIN_TX_OPTIONS);
  } catch (err) {
    if (err instanceof AlreadyJoined) return { kind: "already" };
    throw err;
  }
}

// ── Leave ───────────────────────────────────────────────────────────────────────────────────────────────────────────
export type LeaveOutcome =
  | { kind: "left"; tournamentId: bigint; tournamentRef: string; slug: string; count: number }
  | { kind: "not_in" }
  | { kind: "refused"; refusal: { code: "not_found" } | { code: "conflict"; reason: "already_started" } };

/**
 * Leave takes the tournament row first, as join does (its conditional UPDATE), then the participant row: the same lock
 * order in both transactions, so a member's own join and leave racing (double click, two tabs) wait instead of
 * deadlocking (verify-1 correctness finding 4: leave used to DELETE the participant first and UPDATE the tournament
 * second, the opposite of join, and Postgres answered 40P01 → 500). FOR NO KEY UPDATE conflicts with join's UPDATE but
 * not with the KEY SHARE locks of foreign-key checks.
 */
export function leaveLockSql(slug: string): Prisma.Sql {
  return Prisma.sql`SELECT id FROM tournaments WHERE slug = ${slug} FOR NO KEY UPDATE`;
}

export function leaveDeleteSql(slug: string, userId: bigint): Prisma.Sql {
  return Prisma.sql`
    DELETE FROM tournament_participants p USING tournaments t
     WHERE t.slug = ${slug} AND p."tournamentId" = t.id AND p."userId" = ${userId}::bigint AND t.status = 'LOBBY'
    RETURNING t.id AS "tournamentId", t."referenceId" AS "tournamentRef", t.slug`;
}

export async function leaveTournament(
  db: TransactionRunner,
  input: { slug: string; userId: bigint; userRef: string; now: Date },
): Promise<LeaveOutcome> {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw(leaveLockSql(input.slug));
    const deleted = await tx.$queryRaw<{ tournamentId: bigint; tournamentRef: string; slug: string }[]>(leaveDeleteSql(input.slug, input.userId));
    const d = deleted[0];
    if (!d) {
      const rows = await tx.$queryRaw<{ status: string; joined: boolean }[]>(Prisma.sql`
        SELECT t.status::text AS status,
               EXISTS (SELECT 1 FROM tournament_participants p WHERE p."tournamentId" = t.id AND p."userId" = ${input.userId}::bigint) AS joined
          FROM tournaments t WHERE t.slug = ${input.slug}`);
      const r = rows[0];
      if (!r) return { kind: "refused", refusal: { code: "not_found" } } as const;
      if (r.joined) return { kind: "refused", refusal: { code: "conflict", reason: "already_started" } } as const;
      return { kind: "not_in" } as const;
    }
    const counted = await tx.$queryRaw<{ participantCount: number }[]>(Prisma.sql`
      UPDATE tournaments SET "participantCount" = "participantCount" - 1, "updatedAt" = ${utcTs(input.now)}
       WHERE id = ${BigInt(d.tournamentId)}::bigint AND "participantCount" > 0
      RETURNING "participantCount"`);
    await tx.$executeRaw(dropReminderSql(d.tournamentRef, input.userRef));
    return {
      kind: "left",
      tournamentId: BigInt(d.tournamentId),
      tournamentRef: d.tournamentRef,
      slug: d.slug,
      count: Number(counted[0]?.participantCount ?? 0),
    } as const;
  }, JOIN_TX_OPTIONS);
}

export { reminderDedupeKey };
