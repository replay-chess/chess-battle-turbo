// NOTIFY_WEEKLY (phase-10 plan §7.8, §8.11 "Weekly"): the weekly progress digest of the members of one time zone,
// planned by the p10-weekly slice at Sunday 18:00 local (`wk:<tz>:<isoWeek>`). Per member with WEEKLY_PROGRESS on
// (email or push opt-in, the derived columns) who played or trained this ISO week: games played, average accuracy and
// its change against the week before, mistakes fixed (bank reviews graded Good or Easy) and the training streak →
// one Notification (`weekly_progress:<ref>:<isoWeek>`) → the drain in the same run. Weeks without activity send
// nothing. Members without a stored zone count as UTC.
import { entitledSqlText } from "@repo/db/billing/entitled-sql";
import { weeklyDedupeKey } from "@repo/domain/notify/schedule";
import { addCalendarDays, wallClock, zonedToUtc } from "@repo/domain/notify/zone";
import { idStr, num, stmt, type Row, type Statement } from "../../db/client";
import { doneStatement, lockGuardStatement } from "../../queue/outcome";
import { insertNotificationsStatement, type NotificationInsert } from "../../notify/rows";
import type { JobHandler } from "../types";
import type { AccountDeps } from "../account/deps";
import { drainForJob, notifyRuntime, type NotifyOptions } from "./dispatch";
import { utcTimestampText } from "./reminders";

/** Monday 00:00 local of the week containing `at`, and the Monday before it. */
export function weekBounds(at: Date, timeZone: string): { start: Date; prevStart: Date } {
  const w = wallClock(at, timeZone);
  const monday = addCalendarDays(w.y, w.m, w.d, -w.weekday);
  const prev = addCalendarDays(monday.y, monday.m, monday.d, -7);
  return { start: zonedToUtc(monday.y, monday.m, monday.d, 0, 0, timeZone), prevStart: zonedToUtc(prev.y, prev.m, prev.d, 0, 0, timeZone) };
}

/** The zone's members with WEEKLY_PROGRESS on and their week (§8.11): one statement. */
export function weeklyCandidatesStatement(
  timeZone: string,
  bounds: { start: Date; prevStart: Date; end: Date },
  scope: readonly string[] | null,
): Statement {
  return stmt(
    `SELECT u.id::text AS "userId", u."referenceId" AS ref,
        'WEEKLY_PROGRESS' = ANY(s."pushOptIns") AS push, 'WEEKLY_PROGRESS' = ANY(s."emailOptIns") AS email,
        EXISTS (SELECT 1 FROM push_subscriptions p WHERE p."userId" = u.id AND p."disabledAt" IS NULL) AS "hasDevice",
        (SELECT count(*)::int FROM game_players gp WHERE gp."userId" = u.id AND gp."endedAt" >= $2::timestamp AND gp."endedAt" < $4::timestamp) AS games,
        (SELECT avg(gp.accuracy)::float8 FROM game_players gp WHERE gp."userId" = u.id AND gp."endedAt" >= $2::timestamp AND gp."endedAt" < $4::timestamp AND gp.accuracy IS NOT NULL) AS accuracy,
        (SELECT avg(gp.accuracy)::float8 FROM game_players gp WHERE gp."userId" = u.id AND gp."endedAt" >= $3::timestamp AND gp."endedAt" < $2::timestamp AND gp.accuracy IS NOT NULL) AS "prevAccuracy",
        (SELECT count(*)::int FROM training_attempts a WHERE a."userId" = u.id AND a.deck = 'BANK' AND a.grade IN ('GOOD', 'EASY')
            AND a."reviewedAt" >= $2::timestamp AND a."reviewedAt" < $4::timestamp) AS fixed,
        (SELECT count(*)::int FROM training_attempts a WHERE a."userId" = u.id AND a."reviewedAt" >= $2::timestamp AND a."reviewedAt" < $4::timestamp) AS attempts,
        COALESCE(tp."dayStreak", 0)::int AS streak
   FROM users u
   JOIN user_settings s ON s."userId" = u.id
   LEFT JOIN training_profiles tp ON tp."userId" = u.id
  WHERE COALESCE(u."timeZone", 'UTC') = $1 AND u."isActive" AND ${entitledSqlText("u", "$4::timestamp")}
    AND ('WEEKLY_PROGRESS' = ANY(s."emailOptIns") OR 'WEEKLY_PROGRESS' = ANY(s."pushOptIns"))
    AND ($5::bigint[] IS NULL OR u.id = ANY($5::bigint[]))
  ORDER BY u.id`,
    [timeZone, utcTimestampText(bounds.start.getTime()), utcTimestampText(bounds.prevStart.getTime()), utcTimestampText(bounds.end.getTime()), scope ? [...scope] : null],
  );
}

/** The digest row of one member, or null (no activity, or no medium). */
export function weeklyRow(r: Row, isoWeekAt: Date, timeZone: string, now: Date): NotificationInsert | null {
  const games = num(r.games);
  const attempts = num(r.attempts);
  if (games === 0 && attempts === 0) return null;
  const pushStatus = r.push === true && r.hasDevice === true ? "PENDING" : "SKIPPED";
  const emailStatus = r.email === true ? "PENDING" : "SKIPPED";
  if (pushStatus === "SKIPPED" && emailStatus === "SKIPPED") return null;
  const accuracy = r.accuracy === null || r.accuracy === undefined ? null : Math.round(num(r.accuracy) * 10) / 10;
  const prev = r.prevAccuracy === null || r.prevAccuracy === undefined ? null : Math.round(num(r.prevAccuracy) * 10) / 10;
  const change = accuracy !== null && prev !== null ? Math.round((accuracy - prev) * 10) / 10 : null;
  const fixed = num(r.fixed);
  const body =
    accuracy !== null
      ? `${games} ${games === 1 ? "game" : "games"} at ${accuracy}% accuracy, ${fixed} ${fixed === 1 ? "mistake" : "mistakes"} fixed.`
      : `${games} ${games === 1 ? "game" : "games"}, ${fixed} ${fixed === 1 ? "mistake" : "mistakes"} fixed.`;
  return {
    userId: idStr(r.userId),
    kind: "WEEKLY_PROGRESS",
    dedupeKey: weeklyDedupeKey(String(r.ref), isoWeekAt, timeZone),
    title: "Your week in chess",
    body,
    url: "/games",
    data: { games, accuracy, accuracyChange: change, fixed, streak: num(r.streak) },
    runAt: now,
    pushStatus,
    emailStatus,
  };
}

export function notifyWeeklyHandler(deps: AccountDeps, opts: NotifyOptions = {}): JobHandler<"NOTIFY_WEEKLY"> {
  const runtime = notifyRuntime(deps, opts);
  return {
    kind: "NOTIFY_WEEKLY",
    async run(ctx) {
      const nowMs = ctx.clock.now();
      const now = new Date(nowMs);
      const tz = ctx.payload.timeZone;
      const { start, prevStart } = weekBounds(now, tz);
      const members = await ctx.db.query(weeklyCandidatesStatement(tz, { start, prevStart, end: now }, runtime.scopeUserIds));
      const rows = members.map((r) => weeklyRow(r, now, tz, now)).filter((r): r is NotificationInsert => r !== null);
      let inserted = 0;
      if (rows.length) {
        const [, created] = await ctx.db.batch([lockGuardStatement(ctx.job.id, ctx.me), insertNotificationsStatement(rows, nowMs)]);
        inserted = created?.length ?? 0;
        ctx.heartbeat.noteWrite();
      }
      const drain = await drainForJob(ctx, deps, runtime);
      const result = { timeZone: tz, isoWeek: ctx.payload.isoWeek, members: members.length, inserted, drained: drain.claimed };
      await ctx.db.batch([lockGuardStatement(ctx.job.id, ctx.me), doneStatement(ctx.job.id, ctx.me, result)]);
      ctx.log.info("weekly digest done", result);
      return "done";
    },
  };
}

