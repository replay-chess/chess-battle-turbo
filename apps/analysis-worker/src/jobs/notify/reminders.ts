// NOTIFY_REMINDERS (phase-10 plan §7.8, §8.11 "Run"): the MISTAKES_DUE reminders of one UTC minute, then a drain in
// the same run (no second job). Planned by the p10-reminders slice (`rem:<UTC date>:<minute>`) or upserted by the
// web when a settings change lands inside the planned window.
//
//   1. the day's reminder minutes (index-only on user_settings_reminder_idx) → the wake-cap merge
//      (@repo/domain/notify/schedule): the run serves its own minute and the earlier minutes merged into it;
//   2. the members at those minutes: active, entitled (the SQL twin of isEntitled), with their due bank cards
//      (deck BANK, due ≤ now, not suspended), their `mistakes_due` switches, whether they have an enabled device and
//      their training day start;
//   3. members who already reviewed bank cards in their local training day are dropped (training_days);
//   4. one batched insert (`mistakes_due:<ref>:<localDate>`, ON CONFLICT DO NOTHING): push PENDING when the switch is
//      on and a device exists, email PENDING when its switch is on; a member with neither gets no row;
//   5. the drain (notify/dispatcher.ts) sends them now (quiet hours never apply: 08:00 and 21:30 are outside).
//
// The derived minute columns are written only by the P10 preferences writer (account-v3) and the B12 backfill
// (stage B), so with the flag off no member has a reminder minute and this run inserts nothing.
import { NotificationPrefs } from "@repo/contracts/http/preferences";
import { entitledSqlText } from "@repo/db/billing/entitled-sql";
import { localTrainingDay, mergeReminderMinutes, reminderBody, reminderDedupeKey } from "@repo/domain/notify/schedule";
import { zoneOrUtc } from "@repo/domain/notify/zone";
import { idStr, num, stmt, type Row, type Statement } from "../../db/client";
import { doneStatement, lockGuardStatement } from "../../queue/outcome";
import { insertNotificationsStatement, type NotificationInsert } from "../../notify/rows";
import type { JobHandler } from "../types";
import type { AccountDeps } from "../account/deps";
import { drainForJob, notifyRuntime, type NotifyOptions } from "./dispatch";

/** The naive UTC timestamp text `$n::timestamp` expects (entitledSqlText's "now"). */
export function utcTimestampText(ms: number): string {
  return new Date(ms).toISOString().replace("T", " ").replace("Z", "");
}

/** Every distinct reminder minute and its member count (the planner's read, also the run's merge input). */
export function reminderMinutesStatement(): Statement {
  return stmt(`SELECT "reminderUtcMinute" AS minute, count(*)::int AS n FROM user_settings
  WHERE "reminderUtcMinute" IS NOT NULL GROUP BY 1 ORDER BY 1`);
}

/** The members of a run (§8.11 "Run" query). */
export function reminderCandidatesStatement(minutes: readonly number[], nowMs: number, scope: readonly string[] | null): Statement {
  return stmt(
    `SELECT u.id::text AS "userId", u."referenceId" AS ref, u."timeZone",
        s.prefs -> 'notifications' -> 'channels' -> 'mistakes_due' AS ch,
        COALESCE(tp."dayStartHour", 4)::int AS "dayStartHour",
        EXISTS (SELECT 1 FROM push_subscriptions p WHERE p."userId" = u.id AND p."disabledAt" IS NULL) AS "hasDevice",
        (SELECT count(*)::int FROM training_cards c
          WHERE c."userId" = u.id AND c.deck = 'BANK' AND c.due <= $2::timestamp
            AND (c."suspendedUntil" IS NULL OR c."suspendedUntil" <= $2::timestamp)) AS due
   FROM user_settings s
   JOIN users u ON u.id = s."userId"
   LEFT JOIN training_profiles tp ON tp."userId" = u.id
  WHERE s."reminderUtcMinute" = ANY($1::int[]) AND u."isActive" AND ${entitledSqlText("u", "$2::timestamp")}
    AND ($3::bigint[] IS NULL OR u.id = ANY($3::bigint[]))
  ORDER BY u.id`,
    [[...minutes], utcTimestampText(nowMs), scope ? [...scope] : null],
  );
}

/** Members who already reviewed bank cards in their local training day. */
export function trainedTodayStatement(pairs: readonly { userId: string; day: string }[]): Statement {
  return stmt(
    `SELECT d."userId"::text AS "userId" FROM training_days d
       JOIN unnest($1::bigint[], $2::date[]) AS t(uid, day) ON d."userId" = t.uid AND d.day = t.day
      WHERE d."bankReviewed" > 0`,
    [pairs.map((p) => p.userId), pairs.map((p) => p.day)],
  );
}

interface Candidate {
  userId: string;
  ref: string;
  timeZone: string;
  push: boolean;
  email: boolean;
  dayStartHour: number;
  hasDevice: boolean;
  due: number;
}

export function candidateOf(r: Row): Candidate {
  const channels = NotificationPrefs.parse({ channels: { mistakes_due: r.ch ?? undefined } }).channels.mistakes_due;
  return {
    userId: idStr(r.userId),
    ref: String(r.ref),
    timeZone: zoneOrUtc(typeof r.timeZone === "string" ? r.timeZone : null),
    push: channels.push,
    email: channels.email,
    dayStartHour: num(r.dayStartHour),
    hasDevice: r.hasDevice === true,
    due: num(r.due),
  };
}

/** The MISTAKES_DUE row of one member, or null when no medium would send it. */
export function reminderRow(c: Candidate, now: Date): NotificationInsert | null {
  if (c.due < 1) return null;
  const pushStatus = c.push && c.hasDevice ? "PENDING" : "SKIPPED";
  const emailStatus = c.email ? "PENDING" : "SKIPPED";
  if (pushStatus === "SKIPPED" && emailStatus === "SKIPPED") return null;
  return {
    userId: c.userId,
    kind: "MISTAKES_DUE",
    dedupeKey: reminderDedupeKey(c.ref, now, c.timeZone),
    title: "ReplayChess",
    body: reminderBody(c.due),
    url: "/train",
    data: { due: c.due },
    runAt: now,
    pushStatus,
    emailStatus,
  };
}

export function notifyRemindersHandler(deps: AccountDeps, opts: NotifyOptions = {}): JobHandler<"NOTIFY_REMINDERS"> {
  const runtime = notifyRuntime(deps, opts);
  return {
    kind: "NOTIFY_REMINDERS",
    async run(ctx) {
      const nowMs = ctx.clock.now();
      const now = new Date(nowMs);
      const counts = (await ctx.db.query(reminderMinutesStatement())).map((r) => ({ minute: num(r.minute), n: num(r.n) }));
      // A DST run (p10-dst, `users`) serves only its members at their stored minute, never a merged group.
      const scoped = ctx.payload.users ?? null;
      const group = scoped ? undefined : mergeReminderMinutes(counts, deps.settings.reminderMaxRunsPerDay).find((g) => g.minute === ctx.payload.minute);
      const minutes = group?.minutes ?? [ctx.payload.minute];
      // §10.2 `notify.reminder.merge_lag_s`: how late the earliest minute merged into this run goes out (0: none merged).
      ctx.telemetry.metric("distribution", "notify.reminder.merge_lag_s", (group?.lagMinutes ?? 0) * 60);
      const scope = scoped ? (runtime.scopeUserIds ? scoped.filter((u) => runtime.scopeUserIds!.includes(u)) : scoped) : runtime.scopeUserIds;
      const candidates = (await ctx.db.query(reminderCandidatesStatement(minutes, nowMs, scope))).map(candidateOf);
      const withDue = candidates.filter((c) => c.due >= 1);
      let trained = new Set<string>();
      if (withDue.length) {
        const pairs = withDue.map((c) => ({ userId: c.userId, day: localTrainingDay(now, c.timeZone, c.dayStartHour) }));
        trained = new Set((await ctx.db.query(trainedTodayStatement(pairs))).map((r) => idStr(r.userId)));
      }
      const rows = withDue.filter((c) => !trained.has(c.userId)).map((c) => reminderRow(c, now)).filter((r): r is NotificationInsert => r !== null);
      let inserted = 0;
      if (rows.length) {
        const [, created] = await ctx.db.batch([lockGuardStatement(ctx.job.id, ctx.me), insertNotificationsStatement(rows, nowMs)]);
        inserted = created?.length ?? 0;
        ctx.heartbeat.noteWrite();
      }
      const drain = await drainForJob(ctx, deps, runtime);
      const result = {
        day: ctx.payload.day,
        minute: ctx.payload.minute,
        minutes,
        candidates: candidates.length,
        due: withDue.length,
        trainedToday: trained.size,
        inserted,
        drained: drain.claimed,
        pushSent: drain.pushSent,
        emailSent: drain.emailSent,
      };
      await ctx.db.batch([lockGuardStatement(ctx.job.id, ctx.me), doneStatement(ctx.job.id, ctx.me, result)]);
      ctx.log.info("reminders done", result);
      return "done";
    },
  };
}
