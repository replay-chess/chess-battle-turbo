// The T−5 min start reminder of a tournament (phase-12 plan §7.8, D12-10; interface check §1.2 "producers"): a
// future-dated P10 `Notification` row written in the join transaction (`kind TOURNAMENT_STARTING`, `runAt = startsAt −
// 5 min`, the delivery statuses from the member's `tournament_start` channel) plus P10's NOTIFY_DISPATCH drain row for
// that minute. No tick, no poll: the worker sleeps until the row is due (CA AP-08). The in-app toast is the socket's.
//
// This module holds the rules only: the dedupe key, the copy, `runAt`, and the two statements that move or skip the
// rows of a whole tournament (delay, admin edit of the start, early start, cancel) or of one member (leave). The row
// itself is inserted through P10's `insertNotificationSql` + `notifyDispatchJobSql` (WEB/lib/notify), which the web
// passes in, so the notification table has one writer module.
//
// Every statement is conditional on `"sentAt" IS NULL` (a reminder already sent is history) and uses the unique
// `dedupeKey` index row by row (≤ 256 participants).
import { Prisma } from "@repo/db";
import type { SqlClient } from "@repo/db/live";
import { REMINDER_BEFORE_MS } from "./limits";
import { utcTs } from "./dto";

/** `tstart:<tournamentRef>:<userRef>` (one reminder per member and tournament; P10's dedupe rule). */
export function reminderDedupeKey(tournamentRef: string, userRef: string): string {
  return `tstart:${tournamentRef}:${userRef}`.slice(0, 120);
}

/** When the reminder is due: 5 minutes before the start (never before `now`). */
export function reminderRunAt(startsAt: Date, now: Date): Date {
  const at = startsAt.getTime() - REMINDER_BEFORE_MS;
  return new Date(Math.max(at, now.getTime()));
}

/** A reminder is written only while the start is still more than a minute away (a later join gets the toast only). */
export function wantsReminder(startsAt: Date, now: Date): boolean {
  return startsAt.getTime() - now.getTime() > 60_000;
}

export interface ReminderCopy {
  title: string;
  body: string;
  url: string;
  data: { slug: string; startsAt: string };
}

/** The push/email copy (sentence case, no exclamation mark; P1 copy rules). */
export function reminderCopy(t: { slug: string; name: string; startsAt: Date }): ReminderCopy {
  const name = t.name.trim().slice(0, 80) || "Your tournament";
  return {
    title: `${name} starts in 5 minutes`.slice(0, 120),
    body: "Open the lobby so you're ready when the first pairing comes in.",
    url: `/t/${t.slug}`,
    data: { slug: t.slug, startsAt: t.startsAt.toISOString() },
  };
}

const keyOfParticipant = (tournamentRef: string) =>
  Prisma.sql`'tstart:' || ${tournamentRef}::text || ':' || u."referenceId"`;

/**
 * Moves every unsent reminder of a tournament to the new start (delay, admin edit). Returns the rows moved (the caller
 * enqueues one NOTIFY_DISPATCH row for the new minute when any moved).
 */
export function moveRemindersSql(tournamentId: bigint, tournamentRef: string, newRunAt: Date): Prisma.Sql {
  return Prisma.sql`
    UPDATE notifications n SET "runAt" = ${utcTs(newRunAt)}
      FROM tournament_participants p JOIN users u ON u.id = p."userId"
     WHERE p."tournamentId" = ${tournamentId}::bigint
       AND n."dedupeKey" = ${keyOfParticipant(tournamentRef)}
       AND n."sentAt" IS NULL`;
}

/** Skips every unsent reminder of a tournament (early start, cancel). */
export function skipRemindersSql(tournamentId: bigint, tournamentRef: string): Prisma.Sql {
  return Prisma.sql`
    UPDATE notifications n SET "pushStatus" = 'SKIPPED', "emailStatus" = 'SKIPPED'
      FROM tournament_participants p JOIN users u ON u.id = p."userId"
     WHERE p."tournamentId" = ${tournamentId}::bigint
       AND n."dedupeKey" = ${keyOfParticipant(tournamentRef)}
       AND n."sentAt" IS NULL`;
}

/**
 * Removes one member's unsent reminder (leave). Deleted rather than SKIPPED: the dedupe key is the same on a rejoin, and
 * P10's insert is `ON CONFLICT ("dedupeKey") DO NOTHING`, so a kept SKIPPED row would swallow the rejoin's reminder
 * (verify-1 correctness finding 3). An unsent row has no delivery to keep; a sent one stays.
 */
export function dropReminderSql(tournamentRef: string, userRef: string): Prisma.Sql {
  return Prisma.sql`
    DELETE FROM notifications
     WHERE "dedupeKey" = ${reminderDedupeKey(tournamentRef, userRef)} AND "sentAt" IS NULL`;
}

/** What the web's notification writer needs to insert one reminder (P10's NotificationRow without the delivery). */
export interface ReminderInput {
  userId: bigint;
  userRef: string;
  tournamentRef: string;
  slug: string;
  name: string;
  startsAt: Date;
  now: Date;
}

/**
 * The writer the join transaction calls (WEB passes P10's `insertNotificationSql` + `notifyDispatchJobSql` bound to
 * the member's channel statuses). Returns the reminder's runAt when a row was inserted, else null (flag off, no
 * channel, an existing row).
 */
export type ReminderWriter = (tx: SqlClient, input: ReminderInput) => Promise<Date | null>;
