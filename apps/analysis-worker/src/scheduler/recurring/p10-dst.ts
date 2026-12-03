// p10-dst (phase-10 plan §7.8, §8.10): before p10-reminders plans, the members whose zone changes its UTC offset inside
// the recompute window (now − 26 h → now + 26 h) get their derived minute columns (`reminderUtcMinute`,
// `quietStartUtcMinute`, `quietEndUtcMinute`) recomputed with the same rule as the preferences writer (the next local
// occurrence's offset, @repo/domain/notify/schedule; the web's lib/prefs/derived.ts is pinned to it by a parity test).
//
// Why the window also looks back: a member whose next local occurrence falls between the run before a transition and
// the transition itself (19:00 New York = 00:00 UTC, the change at 07:00 UTC) is planned with the old offset by that
// run, which is right for that occurrence. The run after the transition must then rewrite the column to the new
// offset, although the change is already behind it; a forward-only window would leave the minute an hour off for the
// whole season (verify-1 C1). Recomputing a zone whose change is behind is idempotent (`dstUpdateOf` returns null when
// nothing moved), so the extra day costs one read on two days a year.
//
// Two more gaps (verify-2 C5):
//   (a) a zone that springs forward between two runs moves a member's occurrence one hour EARLIER than the stored
//       minute before the next run can rewrite it (21:30 London: Sunday's 21:30 BST is 20:30 UTC, the stored minute is
//       21:30 UTC until Sunday's 21:00 UTC run, which is after it). So the run also plans, for the members of a zone that
//       changes inside the coming planning window, every local occurrence in that window whose UTC minute differs from
//       the stored one, as a NOTIFY_REMINDERS run scoped to those members (`users`, dedupe `rem:<day>:<m>:dst<run m>`);
//       the reminder's own dedupe key (member + local date) keeps it to one a day.
//   (b) a missed HOUSEKEEPING run around a transition: the look-back is DST_LOOKBACK_MS (8 days), so any run within a
//       week after the change still repairs the minute.
//
// No timer and, on almost every day of the year, no query: `run()` first asks Intl whether ANY zone changes its offset
// in the window; only then does it read the members of the zones that do (one statement) and rewrite their columns in
// one batched UPDATE … FROM unnest(…). It runs in `run()`, i.e. before HOUSEKEEPING's batch, whose p10-reminders read
// then sees the new minutes.
import { NotificationPrefs } from "@repo/contracts/http/preferences";
import { JOB_MAX_ATTEMPTS, JOB_PRIORITY, remindersDstDedupeKey } from "@repo/contracts/internal/jobs";
import { localOccurrences, offsetChangesWithin, quietUtcMinutes, reminderUtcMinute, utcMinuteOf } from "@repo/domain/notify/schedule";
import { isValidTimeZone } from "@repo/domain/notify/zone";
import { idStr, stmt, type Row, type Statement } from "../../db/client";
import { insertStatement, PLAN_WINDOW_MS } from "../daily-plan";
import type { JobRowInput, RecurringSlice } from "./types";

/** How far back a zone's offset change still triggers a recompute: a week of missed runs (verify-2 C5b). */
export const DST_LOOKBACK_MS = 8 * 86_400_000;

let canonicalZones: readonly string[] | null = null;
function allZones(): readonly string[] {
  if (!canonicalZones) {
    const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
    canonicalZones = intl.supportedValuesOf ? intl.supportedValuesOf("timeZone") : [];
  }
  return canonicalZones;
}

/** True when some zone's offset moves inside `[from, to)` (an alias moves only with its canonical zone). */
export function anyZoneChanges(from: Date, to: Date, zones: readonly string[] = allZones()): boolean {
  return zones.some((tz) => offsetChangesWithin(tz, from, to));
}

export function dstZonesStatement(): Statement {
  return stmt(`SELECT DISTINCT u."timeZone" AS tz FROM user_settings s JOIN users u ON u.id = s."userId"
  WHERE u."timeZone" IS NOT NULL AND (s."reminderUtcMinute" IS NOT NULL OR s."quietStartUtcMinute" IS NOT NULL)`);
}

export function dstMembersStatement(zones: readonly string[]): Statement {
  return stmt(
    `SELECT s."userId"::text AS "userId", u."timeZone" AS tz, s.prefs -> 'notifications' AS n,
            s."reminderUtcMinute" AS r, s."quietStartUtcMinute" AS qs, s."quietEndUtcMinute" AS qe
       FROM user_settings s JOIN users u ON u.id = s."userId"
      WHERE u."timeZone" = ANY($1::text[]) AND (s."reminderUtcMinute" IS NOT NULL OR s."quietStartUtcMinute" IS NOT NULL)`,
    [[...zones]],
  );
}

export interface DstUpdate {
  userId: string;
  reminder: number | null;
  quietStart: number | null;
  quietEnd: number | null;
}

/** The recomputed columns of one member (null when nothing changed). */
export function dstUpdateOf(r: Row, now: Date): DstUpdate | null {
  const tz = String(r.tz);
  const prefs = NotificationPrefs.parse(r.n && typeof r.n === "object" ? r.n : {});
  const mistakes = prefs.channels.mistakes_due;
  const reminder = reminderUtcMinute(tz, prefs.reminderTime, now, mistakes.push || mistakes.email);
  const quiet = quietUtcMinutes(tz, now, prefs.quietHours.enabled);
  const next = { reminder, quietStart: quiet?.quietStartUtcMinute ?? null, quietEnd: quiet?.quietEndUtcMinute ?? null };
  const cur = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  if (next.reminder === cur(r.r) && next.quietStart === cur(r.qs) && next.quietEnd === cur(r.qe)) return null;
  return { userId: idStr(r.userId), ...next };
}

export function dstUpdateStatement(updates: readonly DstUpdate[]): Statement {
  return stmt(
    `UPDATE user_settings s SET "reminderUtcMinute" = t.r, "quietStartUtcMinute" = t.qs, "quietEndUtcMinute" = t.qe,
            "updatedAt" = (now() AT TIME ZONE 'UTC')
       FROM unnest($1::bigint[], $2::int[], $3::int[], $4::int[]) AS t(uid, r, qs, qe)
      WHERE s."userId" = t.uid
  RETURNING s."userId"::text AS "userId"`,
    [updates.map((u) => u.userId), updates.map((u) => u.reminder), updates.map((u) => u.quietStart), updates.map((u) => u.quietEnd)],
  );
}

/** The window whose offset changes trigger a recompute at `now`: DST_LOOKBACK_MS back and one planning window ahead. */
export function dstWindow(now: Date): { from: Date; to: Date } {
  return { from: new Date(now.getTime() - DST_LOOKBACK_MS), to: new Date(now.getTime() + PLAN_WINDOW_MS) };
}

/**
 * The scoped NOTIFY_REMINDERS runs for members whose zone changes its offset inside the coming planning window
 * `[now, now + PLAN_WINDOW_MS)`: each local occurrence of their reminder time in it whose UTC minute is not the stored
 * minute (`stored`, after this run's recompute) becomes a run at that instant for the members stored at `stored`.
 * Grouped by (instant, stored minute); pure.
 */
export function dstReminderRuns(
  members: readonly { userId: string; tz: string; reminderTime: string; stored: number | null }[],
  now: Date,
): JobRowInput[] {
  const to = new Date(now.getTime() + PLAN_WINDOW_MS);
  const groups = new Map<string, { at: Date; minute: number; users: string[] }>();
  for (const m of members) {
    if (m.stored === null || !isValidTimeZone(m.tz) || !offsetChangesWithin(m.tz, now, to)) continue;
    for (const at of localOccurrences(m.tz, m.reminderTime, now, to)) {
      if (utcMinuteOf(at) === m.stored) continue;
      const key = `${at.getTime()}:${m.stored}`;
      const g = groups.get(key) ?? { at, minute: m.stored, users: [] };
      g.users.push(m.userId);
      groups.set(key, g);
    }
  }
  const out: JobRowInput[] = [];
  for (const g of groups.values()) {
    const day = g.at.toISOString().slice(0, 10);
    // The payload carries at most DST_RUN_USERS members; a larger group becomes several runs (`…:dst<m>`, `…:dst<m>:1`, …).
    for (let i = 0; i * DST_RUN_USERS < g.users.length; i++) {
      const key = remindersDstDedupeKey(day, g.minute, utcMinuteOf(g.at));
      out.push({
        kind: "NOTIFY_REMINDERS",
        priority: JOB_PRIORITY.NOTIFY,
        payload: { v: 1, day, minute: g.minute, users: g.users.slice(i * DST_RUN_USERS, (i + 1) * DST_RUN_USERS) },
        dedupeKey: i === 0 ? key : `${key}:${i}`,
        runAt: g.at,
        maxAttempts: JOB_MAX_ATTEMPTS.NOTIFY_REMINDERS,
      });
    }
  }
  return out;
}

/** The members one DST run carries (the payload's `users` limit). */
export const DST_RUN_USERS = 1000;

/** The member zones (from the database) the run at `now` recomputes. */
export function dstZonesToRecompute(zones: readonly string[], now: Date): string[] {
  const { from, to } = dstWindow(now);
  return zones.filter((tz) => isValidTimeZone(tz) && offsetChangesWithin(tz, from, to));
}

export const p10Dst: RecurringSlice = {
  id: "p10-dst",
  async run(ctx) {
    const now = ctx.now;
    const { from, to } = dstWindow(now);
    if (!anyZoneChanges(from, to)) return;
    const zones = dstZonesToRecompute((await ctx.db.query(dstZonesStatement())).map((r) => String(r.tz)), now);
    if (zones.length === 0) return;
    const rows = await ctx.db.query(dstMembersStatement(zones));
    const updates = rows.map((r) => dstUpdateOf(r, now)).filter((u): u is DstUpdate => u !== null);
    const updatedBy = new Map(updates.map((u) => [u.userId, u]));
    const runs = dstReminderRuns(
      rows.map((r) => {
        const updated = updatedBy.get(idStr(r.userId));
        const cur = r.r === null || r.r === undefined ? null : Number(r.r);
        const prefs = NotificationPrefs.parse(r.n && typeof r.n === "object" ? r.n : {});
        return { userId: idStr(r.userId), tz: String(r.tz), reminderTime: prefs.reminderTime, stored: updated ? updated.reminder : cur };
      }),
      now,
    );
    const writes = [...(updates.length ? [dstUpdateStatement(updates)] : []), ...runs.map(insertStatement)];
    if (writes.length) await ctx.db.batch(writes);
    ctx.log.info("dst recompute", { zones: zones.length, members: updates.length, scopedRuns: runs.length });
  },
};
