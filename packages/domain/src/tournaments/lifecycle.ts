// Tournament lifecycle writes (phase-12 plan §7.2 TOU-9a/b, §7.3 ADM-8e, §7.4 INT-11a/b, §7.8, §8.7, D12-12): start
// (host, admin or the socket's scheduler), the scheduler's one 10-minute delay and its cancel, end now, cancel by an
// admin, finalize, and the daily backstop's selections. Each write is ONE short transaction that first locks the
// tournament row (`SELECT … FOR UPDATE` on the slug key), so a write never interleaves with another lifecycle write or
// with the finish statement's scoring clause (DB/src/live/finish.fragments.p12.ts takes the same row lock in its `tt`
// CTE: a game that finishes after the finalize committed is not scored, and one that committed first is in the frozen
// standings). Every write is conditional on the state it changes, so a retry (the socket's outbox) answers `noop` or
// the stored result instead of writing twice. All instants are the caller's clock (`ctx.now`).
//
// Side effects outside the database (WS-7 pushes, cache purges, audit rows written after the commit, PostHog, the
// podium milestone jobs) are the web's, from `after()`; the outcome carries what they need.
import type { StandingRow } from "@repo/contracts/http/tournaments";
import { Prisma } from "@repo/db";
import { buildFinalStandings, parseFinalStandings } from "@repo/db/json";
import type { SqlClient } from "@repo/db/live";
import { msOf, standingSourceOf, utcTs } from "./dto";
import type { TransactionRunner } from "./join";
import {
  CANCELLED_NOT_ENOUGH_PLAYERS,
  endsAtFor,
  forcedFinalizeAt,
  lateJoinUntilFor,
  MAX_START_DELAYS,
  maxGameSec,
  MIN_PLAYERS_TO_START,
  REMINDER_BEFORE_MS,
  START_DELAY_MS,
} from "./limits";
import { moveRemindersSql, reminderRunAt, skipRemindersSql } from "./reminders";
import { finalRowsSql, finalStandingsDoc, frozenStandingRow } from "./standings";
import { rankOrderSql } from "./ranking";

export const LIFECYCLE_TX_OPTIONS = { maxWait: 5_000, timeout: 10_000 } as const;
/** The scheduler's start may arrive this much before `startsAt` (clock skew between the socket box and the web). */
export const START_EARLY_TOLERANCE_MS = 60_000;
/** The daily backstop cancels a LOBBY tournament whose start passed this long ago (the socket was down). */
export const STALE_LOBBY_MS = 60 * 60_000;
/** … and finalizes an ACTIVE one this long after `endsAt + maxGameSec`. */
export const FINALIZE_BACKSTOP_GRACE_MS = 10 * 60_000;
export const CANCELLED_STALE = "stale";

export type Status = "LOBBY" | "ACTIVE" | "COMPLETED" | "CANCELLED";

/** The locked row every lifecycle write reads first. */
export interface LockedTournament {
  id: bigint;
  ref: string;
  slug: string;
  name: string;
  status: Status;
  hostUserId: bigint | null;
  participantCount: number;
  startsAt: Date;
  durationMinutes: number;
  initialSeconds: number;
  incrementSeconds: number;
  startDelays: number;
  endsAt: Date | null;
  lateJoinUntil: Date | null;
  finalizedAt: Date | null;
  standingsVersion: number;
  finalStandings: unknown;
  startedAt: Date | null;
}

export function lockSql(slug: string): Prisma.Sql {
  return Prisma.sql`
    SELECT id, "referenceId" AS ref, slug, name, status::text AS status, "hostUserId", "participantCount",
           (extract(epoch FROM "scheduledStartAt") * 1000)::float8 AS "startsAtMs", "durationMinutes",
           "initialTimeSeconds" AS "initialSeconds", "incrementSeconds", "startDelays",
           (extract(epoch FROM "endsAt") * 1000)::float8 AS "endsAtMs",
           (extract(epoch FROM "lateJoinUntil") * 1000)::float8 AS "lateJoinUntilMs",
           (extract(epoch FROM "finalizedAt") * 1000)::float8 AS "finalizedAtMs",
           (extract(epoch FROM "startedAt") * 1000)::float8 AS "startedAtMs",
           "standingsVersion", "finalStandings"
      FROM tournaments WHERE slug = ${slug} AND slug IS NOT NULL
     FOR UPDATE`;
}

const dateOf = (v: unknown): Date | null => {
  const m = msOf(v);
  return m === null ? null : new Date(m);
};

export async function lockTournament(tx: SqlClient, slug: string): Promise<LockedTournament | null> {
  const rows = await tx.$queryRaw<Record<string, unknown>[]>(lockSql(slug));
  const r = rows[0];
  if (!r) return null;
  return {
    id: BigInt(r.id as bigint),
    ref: String(r.ref),
    slug: String(r.slug),
    name: String(r.name ?? ""),
    status: String(r.status) as Status,
    hostUserId: r.hostUserId === null || r.hostUserId === undefined ? null : BigInt(r.hostUserId as bigint),
    participantCount: Number(r.participantCount ?? 0),
    startsAt: dateOf(r.startsAtMs) ?? new Date(0),
    durationMinutes: Number(r.durationMinutes),
    initialSeconds: Number(r.initialSeconds),
    incrementSeconds: Number(r.incrementSeconds),
    startDelays: Number(r.startDelays ?? 0),
    endsAt: dateOf(r.endsAtMs),
    lateJoinUntil: dateOf(r.lateJoinUntilMs),
    finalizedAt: dateOf(r.finalizedAtMs),
    standingsVersion: Number(r.standingsVersion ?? 0),
    finalStandings: r.finalStandings ?? null,
    startedAt: dateOf(r.startedAtMs),
  };
}

/** Writes one NOTIFY_DISPATCH drain row for reminders moved to `runAt` (P10's `notifyDispatchJobSql`, from the web). */
export type DispatchWriter = (tx: SqlClient, runAt: Date) => Promise<void>;

export interface LifecycleDeps {
  dispatchAt?: DispatchWriter;
}

export type LifecycleRefusal =
  | { code: "not_found" }
  | { code: "forbidden"; reason: "not_host" }
  | { code: "conflict"; reason: "already_started" | "not_enough_players" | "already_ended" | "not_active" | "not_finished" };

// ── Start ───────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface Started {
  startedAt: Date;
  endsAt: Date;
  lateJoinUntil: Date;
  /** > 0 when started before `startsAt` (the host's early start). */
  secondsEarly: number;
  /** The reminders were skipped (a start more than 5 min early). */
  remindersSkipped: boolean;
}

function startSql(id: bigint, now: Date, endsAt: Date, lateJoinUntil: Date): Prisma.Sql {
  return Prisma.sql`
    UPDATE tournaments SET status = 'ACTIVE', "startedAt" = ${utcTs(now)}, "endsAt" = ${utcTs(endsAt)},
           "lateJoinUntil" = ${utcTs(lateJoinUntil)}, "updatedAt" = ${utcTs(now)}
     WHERE id = ${id}::bigint AND status = 'LOBBY' AND "participantCount" >= ${MIN_PLAYERS_TO_START}::int
    RETURNING id`;
}

async function applyStart(tx: SqlClient, t: LockedTournament, now: Date): Promise<Started | null> {
  const endsAt = endsAtFor(now, t.durationMinutes);
  const lateJoinUntil = lateJoinUntilFor(endsAt);
  const rows = await tx.$queryRaw<unknown[]>(startSql(t.id, now, endsAt, lateJoinUntil));
  if (!rows.length) return null;
  const earlyMs = t.startsAt.getTime() - now.getTime();
  const remindersSkipped = earlyMs > REMINDER_BEFORE_MS;
  if (remindersSkipped) await tx.$executeRaw(skipRemindersSql(t.id, t.ref));
  return { startedAt: now, endsAt, lateJoinUntil, secondsEarly: Math.max(0, Math.floor(earlyMs / 1000)), remindersSkipped };
}

export type HostStartOutcome =
  | { kind: "started"; tournament: LockedTournament; started: Started }
  | { kind: "refused"; refusal: LifecycleRefusal };

/** TOU-9a: the host (`hostUserId`) or an admin starts a LOBBY tournament with at least two players now. */
export async function startByHost(
  db: TransactionRunner,
  input: { slug: string; now: Date; userId: bigint; isAdmin: boolean },
): Promise<HostStartOutcome> {
  return db.$transaction(async (tx) => {
    const t = await lockTournament(tx, input.slug);
    if (!t || t.status === "CANCELLED") return { kind: "refused", refusal: { code: "not_found" } } as const;
    if (!input.isAdmin && t.hostUserId !== input.userId) return { kind: "refused", refusal: { code: "forbidden", reason: "not_host" } } as const;
    if (t.status !== "LOBBY") return { kind: "refused", refusal: { code: "conflict", reason: "already_started" } } as const;
    if (t.participantCount < MIN_PLAYERS_TO_START) {
      return { kind: "refused", refusal: { code: "conflict", reason: "not_enough_players" } } as const;
    }
    const started = await applyStart(tx, t, input.now);
    if (!started) return { kind: "refused", refusal: { code: "conflict", reason: "already_started" } } as const;
    return { kind: "started", tournament: t, started } as const;
  }, LIFECYCLE_TX_OPTIONS);
}

export type ScheduledStartOutcome =
  | { kind: "started"; tournament: LockedTournament; started: Started }
  | { kind: "delayed"; tournament: LockedTournament; startsAt: Date; remindersMoved: number }
  | { kind: "cancelled"; tournament: LockedTournament }
  | { kind: "noop"; status: "lobby" | "active" | "completed" | "cancelled" }
  | { kind: "not_found" };

/**
 * INT-11a at `startsAt` (§8.7): ≥ 2 players → started; fewer and no delay used → the start moves 10 minutes (once), the
 * reminders move with it; fewer after the delay → cancelled (`not_enough_players`), reminders skipped. Not LOBBY, or
 * called more than a minute before the start → noop with the current status (a retry or a stale timer).
 */
export async function startOnSchedule(
  db: TransactionRunner,
  input: { slug: string; now: Date },
  deps: LifecycleDeps = {},
): Promise<ScheduledStartOutcome> {
  return db.$transaction(async (tx) => {
    const t = await lockTournament(tx, input.slug);
    if (!t) return { kind: "not_found" } as const;
    if (t.status !== "LOBBY") return { kind: "noop", status: t.status.toLowerCase() as "active" | "completed" | "cancelled" } as const;
    if (input.now.getTime() < t.startsAt.getTime() - START_EARLY_TOLERANCE_MS) return { kind: "noop", status: "lobby" } as const;
    if (t.participantCount >= MIN_PLAYERS_TO_START) {
      const started = await applyStart(tx, t, input.now);
      if (started) return { kind: "started", tournament: t, started } as const;
      return { kind: "noop", status: "lobby" } as const;
    }
    if (t.startDelays < MAX_START_DELAYS) {
      const startsAt = new Date(t.startsAt.getTime() + START_DELAY_MS);
      const lateJoinUntil = lateJoinUntilFor(endsAtFor(startsAt, t.durationMinutes));
      await tx.$executeRaw(Prisma.sql`
        UPDATE tournaments SET "scheduledStartAt" = ${utcTs(startsAt)}, "lateJoinUntil" = ${utcTs(lateJoinUntil)},
               "startDelays" = "startDelays" + 1, "updatedAt" = ${utcTs(input.now)}
         WHERE id = ${t.id}::bigint AND status = 'LOBBY'`);
      const runAt = reminderRunAt(startsAt, input.now);
      const moved = await tx.$executeRaw(moveRemindersSql(t.id, t.ref, runAt));
      if (moved > 0 && deps.dispatchAt) await deps.dispatchAt(tx, runAt);
      return { kind: "delayed", tournament: t, startsAt, remindersMoved: moved } as const;
    }
    await tx.$executeRaw(Prisma.sql`
      UPDATE tournaments SET status = 'CANCELLED', "cancelledReason" = ${CANCELLED_NOT_ENOUGH_PLAYERS}, "updatedAt" = ${utcTs(input.now)}
       WHERE id = ${t.id}::bigint AND status = 'LOBBY'`);
    await tx.$executeRaw(skipRemindersSql(t.id, t.ref));
    return { kind: "cancelled", tournament: t } as const;
  }, LIFECYCLE_TX_OPTIONS);
}

// ── End now (TOU-9b) ────────────────────────────────────────────────────────────────────────────────────────────────
export type EndOutcome = { kind: "ended"; tournament: LockedTournament; endsAt: Date } | { kind: "refused"; refusal: LifecycleRefusal };

/** Pairing stops now; running games finish and count. ACTIVE and not yet past `endsAt` only. */
export async function endNow(
  db: TransactionRunner,
  input: { slug: string; now: Date; userId: bigint; isAdmin: boolean },
): Promise<EndOutcome> {
  return db.$transaction(async (tx) => {
    const t = await lockTournament(tx, input.slug);
    if (!t || t.status === "CANCELLED") return { kind: "refused", refusal: { code: "not_found" } } as const;
    if (!input.isAdmin && t.hostUserId !== input.userId) return { kind: "refused", refusal: { code: "forbidden", reason: "not_host" } } as const;
    if (t.status === "LOBBY") return { kind: "refused", refusal: { code: "conflict", reason: "not_active" } } as const;
    if (t.status !== "ACTIVE" || (t.endsAt && t.endsAt.getTime() <= input.now.getTime())) {
      return { kind: "refused", refusal: { code: "conflict", reason: "already_ended" } } as const;
    }
    await tx.$executeRaw(Prisma.sql`
      UPDATE tournaments SET "endsAt" = ${utcTs(input.now)}, "lateJoinUntil" = LEAST("lateJoinUntil", ${utcTs(input.now)}),
             "updatedAt" = ${utcTs(input.now)}
       WHERE id = ${t.id}::bigint AND status = 'ACTIVE' AND "endsAt" > ${utcTs(input.now)}`);
    return { kind: "ended", tournament: t, endsAt: input.now } as const;
  }, LIFECYCLE_TX_OPTIONS);
}

// ── Cancel (ADM-8e, the backstop) ───────────────────────────────────────────────────────────────────────────────────
export type CancelOutcome = { kind: "cancelled"; tournament: LockedTournament } | { kind: "refused"; refusal: LifecycleRefusal };

/** LOBBY or ACTIVE → CANCELLED with the reason; the reminders are skipped. Running games finish unscored (§8.1). */
export async function cancelTournament(
  db: TransactionRunner,
  input: { slug: string; now: Date; reason: string },
): Promise<CancelOutcome> {
  return db.$transaction(async (tx) => {
    const t = await lockTournament(tx, input.slug);
    if (!t) return { kind: "refused", refusal: { code: "not_found" } } as const;
    if (t.status !== "LOBBY" && t.status !== "ACTIVE") return { kind: "refused", refusal: { code: "conflict", reason: "already_ended" } } as const;
    await tx.$executeRaw(Prisma.sql`
      UPDATE tournaments SET status = 'CANCELLED', "cancelledReason" = ${input.reason.trim().slice(0, 200)}, "updatedAt" = ${utcTs(input.now)}
       WHERE id = ${t.id}::bigint AND status IN ('LOBBY', 'ACTIVE')`);
    await tx.$executeRaw(skipRemindersSql(t.id, t.ref));
    return { kind: "cancelled", tournament: t } as const;
  }, LIFECYCLE_TX_OPTIONS);
}

// ── Finalize (INT-11b) ──────────────────────────────────────────────────────────────────────────────────────────────
export interface FinalParticipant {
  userId: bigint | null;
  userRef: string | null;
  rank: number;
  games: number;
  score: number;
}

export type FinalizeOutcome =
  | {
      kind: "finalized";
      tournament: LockedTournament;
      finalVersion: number;
      podium: StandingRow[];
      participants: FinalParticipant[];
      games: number;
      at: Date;
    }
  | { kind: "stored"; finalVersion: number; podium: StandingRow[] }
  | { kind: "refused"; refusal: LifecycleRefusal };

/** Ranks every active participant in the D12-13 order and snapshots the display name (P10's deletion keeps it). */
export function freezeRanksSql(tournamentId: bigint): Prisma.Sql {
  return Prisma.sql`
    WITH r AS (
      SELECT p.id, ROW_NUMBER() OVER (ORDER BY ${Prisma.raw(rankOrderSql("p"))}) AS rank,
             left(coalesce(nullif(btrim(u."displayName"), ''), nullif(btrim(u.name), '')), 40) AS name
        FROM tournament_participants p LEFT JOIN users u ON u.id = p."userId"
       WHERE p."tournamentId" = ${tournamentId}::bigint AND p."withdrawnAt" IS NULL)
    UPDATE tournament_participants p
       SET "finalRank" = r.rank, "displayName" = coalesce(r.name, p."displayName")
      FROM r WHERE p.id = r.id`;
}

/** Clock skew between the socket that arms the forced finalize and the web that runs it. */
export const FORCED_FINALIZE_SKEW_MS = 60_000;

/**
 * Whether a forced finalize (trigger (c), `endsAt + maxGameSec`) is due by the row itself, allowing
 * FORCED_FINALIZE_SKEW_MS of clock skew. Pure.
 */
export function forcedFinalizeDue(t: Pick<LockedTournament, "endsAt" | "initialSeconds" | "incrementSeconds">, now: Date): boolean {
  if (!t.endsAt) return false;
  const at = forcedFinalizeAt(t.endsAt, { initialSeconds: t.initialSeconds, incrementSeconds: t.incrementSeconds });
  return now.getTime() >= at.getTime() - FORCED_FINALIZE_SKEW_MS;
}

/**
 * Freezes the standings: COMPLETED + `completedAt` + `finalizedAt`, `finalRank` for every row, the FinalStandingsV1
 * document. Guarded by `finalizedAt IS NULL`; a second call returns the stored result. Not forced: only at or after
 * `endsAt` (409 not_finished before). Forced: only once the row's `endsAt + maxGameSec` is due (409 not_finished
 * before), whatever times the caller armed its timer from. A LOBBY or CANCELLED tournament is never finalized (409).
 */
export async function finalizeTournament(
  db: TransactionRunner,
  input: { slug: string; now: Date; forced: boolean },
): Promise<FinalizeOutcome> {
  return db.$transaction(async (tx) => {
    const t = await lockTournament(tx, input.slug);
    if (!t) return { kind: "refused", refusal: { code: "not_found" } } as const;
    if (t.finalizedAt) {
      const doc = parseFinalStandings(t.finalStandings);
      return { kind: "stored", finalVersion: t.standingsVersion, podium: (doc?.rows ?? []).slice(0, 3).map(frozenStandingRow) } as const;
    }
    if (t.status === "CANCELLED" || t.status === "COMPLETED") return { kind: "refused", refusal: { code: "conflict", reason: "already_ended" } } as const;
    if (t.status === "LOBBY") return { kind: "refused", refusal: { code: "conflict", reason: "not_active" } } as const;
    if (!input.forced && (!t.endsAt || input.now.getTime() < t.endsAt.getTime())) {
      return { kind: "refused", refusal: { code: "conflict", reason: "not_finished" } } as const;
    }
    if (input.forced && !forcedFinalizeDue(t, input.now)) {
      // A forced finalize armed from stale times (an old cached schedule, a socket that booted on one): the row's own
      // `endsAt + maxGameSec` decides, so a live arena is never closed early with its games unscored.
      return { kind: "refused", refusal: { code: "conflict", reason: "not_finished" } } as const;
    }
    // Not forced: never while a game of the arena is IN_PROGRESS (plan §8.7 (a) "when the socket has no live game";
    // verify-1 correctness 1). A pair the web accepted just before `endsAt` can reach the socket after its own close
    // timer fired; that game must still finish and count. The probe sits in the UPDATE (games_tournament_live_idx),
    // whose snapshot is taken after this transaction holds the row lock, so an INT-10 pairing that committed while we
    // waited for the lock is seen. 0 rows → 409 not_finished, nothing written; the socket's finalize (b) after that
    // game, or the forced (c), finalizes later.
    const updated = await tx.$executeRaw(Prisma.sql`
      UPDATE tournaments SET status = 'COMPLETED', "completedAt" = ${utcTs(input.now)}, "finalizedAt" = ${utcTs(input.now)},
             "updatedAt" = ${utcTs(input.now)}
       WHERE id = ${t.id}::bigint AND status = 'ACTIVE' AND "finalizedAt" IS NULL
         ${input.forced ? Prisma.empty : Prisma.sql`AND NOT EXISTS (SELECT 1 FROM games g WHERE g."tournamentId" = ${t.id}::bigint AND g.status = 'IN_PROGRESS')`}`);
    if (updated === 0) return { kind: "refused", refusal: { code: "conflict", reason: "not_finished" } } as const;
    await tx.$executeRaw(freezeRanksSql(t.id));
    const raw = await tx.$queryRaw<Record<string, unknown>[]>(finalRowsSql(t.id));
    const sources = raw.map(standingSourceOf);
    const doc = buildFinalStandings(finalStandingsDoc(sources, input.now));
    await tx.$executeRaw(Prisma.sql`UPDATE tournaments SET "finalStandings" = ${JSON.stringify(doc)}::jsonb WHERE id = ${t.id}::bigint`);
    const participants: FinalParticipant[] = raw.map((r, i) => ({
      userId: r.userId === null || r.userId === undefined ? null : BigInt(String(r.userId)),
      userRef: doc.rows[i]!.userRef,
      rank: doc.rows[i]!.rank,
      games: doc.rows[i]!.games,
      score: doc.rows[i]!.score,
    }));
    const games = Math.round(participants.reduce((n, p) => n + p.games, 0) / 2);
    return {
      kind: "finalized",
      tournament: t,
      finalVersion: t.standingsVersion,
      podium: doc.rows.slice(0, 3).map(frozenStandingRow),
      participants,
      games,
      at: input.now,
    } as const;
  }, LIFECYCLE_TX_OPTIONS);
}

// ── Daily backstop (§7.8) ───────────────────────────────────────────────────────────────────────────────────────────
const MAX_GAME_BASE_SEC = maxGameSec({ initialSeconds: 0, incrementSeconds: 0 });

/**
 * ACTIVE engine arenas (slug set) whose `endsAt + maxGameSec + 10 min` passed and are not finalized (the socket missed
 * its finalize). `maxGameSec` is the domain formula: base + 2 × (initial + 60 × increment) seconds.
 */
export function overdueActiveSql(now: Date, limit = 50): Prisma.Sql {
  return Prisma.sql`
    SELECT slug FROM tournaments
     WHERE slug IS NOT NULL AND status = 'ACTIVE' AND "finalizedAt" IS NULL AND "endsAt" IS NOT NULL
       AND "endsAt" + make_interval(secs => ${MAX_GAME_BASE_SEC}::int + 2 * ("initialTimeSeconds" + 60 * "incrementSeconds")
                                            + ${FINALIZE_BACKSTOP_GRACE_MS / 1000}::int) < ${utcTs(now)}
     ORDER BY "endsAt" LIMIT ${limit}`;
}

/** LOBBY engine arenas whose start passed more than an hour ago (the socket never started them). */
export function staleLobbySql(now: Date, limit = 50): Prisma.Sql {
  return Prisma.sql`
    SELECT slug FROM tournaments
     WHERE slug IS NOT NULL AND status = 'LOBBY' AND "scheduledStartAt" < ${utcTs(new Date(now.getTime() - STALE_LOBBY_MS))}
     ORDER BY "scheduledStartAt" LIMIT ${limit}`;
}
