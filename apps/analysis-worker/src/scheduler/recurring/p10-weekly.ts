// p10-weekly (phase-10 plan §7.8, §8.11 "Weekly"): on Saturday and Sunday HOUSEKEEPING runs (21:00 UTC; the 26-h
// windows of the two days cover Sunday 18:00 local in every zone from UTC+14 to UTC−12), one NOTIFY_WEEKLY row per time
// zone that has a member with the WEEKLY_PROGRESS opt-in, at Sunday 18:00 local (`wk:<tz>:<isoWeek>`; the overlap of
// the two windows is absorbed by the key). Other days add nothing to the batch. Members without a zone count as UTC.
import { JOB_MAX_ATTEMPTS, JOB_PRIORITY, weeklyDedupeKey } from "@repo/contracts/internal/jobs";
import { weeklyRunAt } from "@repo/domain/notify/schedule";
import { isoWeekKey, isValidTimeZone, wallClock } from "@repo/domain/notify/zone";
import { stmt, type Statement } from "../../db/client";
import { insertStatement, PLAN_WINDOW_MS } from "../daily-plan";
import type { JobRowInput, RecurringSlice } from "./types";

export function weeklyZonesStatement(): Statement {
  return stmt(`SELECT DISTINCT COALESCE(u."timeZone", 'UTC') AS tz FROM user_settings s JOIN users u ON u.id = s."userId"
  WHERE u."isActive" AND ('WEEKLY_PROGRESS' = ANY(s."emailOptIns") OR 'WEEKLY_PROGRESS' = ANY(s."pushOptIns")) ORDER BY 1`);
}

/** Saturday or Sunday in UTC: the only days whose window can hold a Sunday 18:00 somewhere. */
export function isWeeklyPlanningDay(now: Date): boolean {
  const d = now.getUTCDay();
  return d === 6 || d === 0;
}

export function weeklyRows(zones: readonly string[], from: Date, to: Date): JobRowInput[] {
  const out: JobRowInput[] = [];
  for (const tz of zones) {
    if (!isValidTimeZone(tz)) continue;
    const at = weeklyRunAt(tz, from, to);
    if (!at) continue;
    const w = wallClock(at, tz);
    const isoWeek = isoWeekKey(w.y, w.m, w.d);
    out.push({
      kind: "NOTIFY_WEEKLY",
      priority: JOB_PRIORITY.NOTIFY,
      payload: { v: 1, timeZone: tz, isoWeek },
      dedupeKey: weeklyDedupeKey(tz, isoWeek),
      runAt: at,
      maxAttempts: JOB_MAX_ATTEMPTS.NOTIFY_WEEKLY,
    });
  }
  return out;
}

export const p10Weekly: RecurringSlice = {
  id: "p10-weekly",
  statements: (ctx) => (isWeeklyPlanningDay(ctx.now) ? [weeklyZonesStatement()] : []),
  async after(ctx, [zones]) {
    const tzs = (zones ?? []).map((r) => String(r.tz));
    const rows = weeklyRows(tzs, ctx.now, new Date(ctx.now.getTime() + PLAN_WINDOW_MS));
    if (rows.length === 0) return;
    await ctx.db.batch(rows.map(insertStatement));
    ctx.log.info("weekly digests planned", { zones: tzs.length, runs: rows.length });
  },
};
