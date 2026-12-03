// p10-reminders (phase-10 plan §7.8, §8.11 "Planning", D9): one NOTIFY_REMINDERS row per distinct reminder minute that
// has at least one member, at each instant of that minute inside the planning window (now → now + 26 h), with the
// wake cap REMINDER_MAX_RUNS_PER_DAY (the later minute absorbs the earlier one: a reminder is never early). Dedupe
// `rem:<UTC date>:<minute>` (ON CONFLICT DO NOTHING, so planning twice inserts once; a settings change inside the
// window upserts its own row from the web).
//
// `statements()` adds ONE index-only read to HOUSEKEEPING's batch (user_settings_reminder_idx; it runs after p10-dst's
// recompute, which happens in `run()`, before the batch); `after()` inserts the planned rows in one round trip, and
// none when no member has a reminder minute (account-v3 off: nobody does).
import { JOB_MAX_ATTEMPTS, JOB_PRIORITY, remindersDedupeKey } from "@repo/contracts/internal/jobs";
import { planReminderRuns } from "@repo/domain/notify/schedule";
import { num } from "../../db/client";
import { reminderMinutesStatement } from "../../jobs/notify/reminders";
import { insertStatement, PLAN_WINDOW_MS } from "../daily-plan";
import type { JobRowInput, RecurringSlice } from "./types";

/** The planned rows for one window (pure, so the window-split property is testable). */
export function reminderRows(counts: readonly { minute: number; n: number }[], from: Date, to: Date, cap: number): JobRowInput[] {
  return planReminderRuns(counts, from, to, cap).map((run) => {
    const day = run.runAt.toISOString().slice(0, 10);
    return {
      kind: "NOTIFY_REMINDERS",
      priority: JOB_PRIORITY.NOTIFY,
      payload: { v: 1, day, minute: run.minute },
      dedupeKey: remindersDedupeKey(day, run.minute),
      runAt: run.runAt,
      maxAttempts: JOB_MAX_ATTEMPTS.NOTIFY_REMINDERS,
    };
  });
}

export function p10RemindersSlice(cap: () => number = () => Number(process.env.REMINDER_MAX_RUNS_PER_DAY) || 24): RecurringSlice {
  return {
    id: "p10-reminders",
    statements: () => [reminderMinutesStatement()],
    async after(ctx, [counts]) {
      const minutes = (counts ?? []).map((r) => ({ minute: num(r.minute), n: num(r.n) }));
      if (minutes.length === 0) return;
      const from = ctx.now;
      const rows = reminderRows(minutes, from, new Date(from.getTime() + PLAN_WINDOW_MS), cap());
      if (rows.length === 0) return;
      const out = await ctx.db.batch(rows.map(insertStatement));
      ctx.log.info("reminders planned", { minutes: minutes.length, runs: rows.length, inserted: out.filter((r) => r.length > 0).length });
    },
  };
}

export const p10Reminders: RecurringSlice = p10RemindersSlice();
