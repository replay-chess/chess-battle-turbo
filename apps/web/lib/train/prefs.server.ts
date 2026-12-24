// W8 `PATCH /api/train/prefs` (phase-05 plan §7.3 W8; consistency 10.5 a: the only writer of training prefs). One
// transaction: the time zone goes to `users."timeZone"` (P4's column; validated against the runtime's IANA list by
// the contract's TimeZone schema), the rest to the training profile (created with the seed when missing, only the
// fields present change). `newPerDay` above the cap (after merging with the stored row) is 400
// `new_per_day_above_cap`. A `dayStartHour` change applies from the next local day (today's row keeps its key); a
// `releaseHour` change re-snaps nothing retroactively.
//
// Phase 10 (plan §4.18, §7.3 W8, §8.10): a time-zone change also recomputes the member's derived notification columns
// (`user_settings` reminder/quiet minutes and opt-ins, lib/prefs/derived.ts) in the same transaction, for members who
// saved notification preferences (the B12 predicate: `prefs ? 'notifications'`); the route then emits
// `profile:updated {fields:["timeZone"]}` and upserts the next reminder run after commit (`updatePrefsWithEffects`).
// `newPerDay ≤ bankDailyCap` (stored or patched) stays P5's check above.
import { Prisma } from "@repo/db";
import { NotificationPrefs } from "@repo/contracts/http/preferences";
import type { TrainPrefs, TrainPrefsPatch } from "@repo/contracts/http/train";
import { derivedSetItems } from "@repo/domain/prefs/deriveColumns";
import { deriveNotificationColumns } from "@/lib/prefs/derived";
import type { Viewer } from "@/lib/auth/viewer";
import { DataError } from "@/lib/data/errors";
import { timeZoneOf } from "./day.server";
import { NOW_UTC, trainDeps, type TrainDeps } from "./db.server";
import { insertProfileSql, profileOfRow, profileSql, readProfile } from "./profile.server";

/** What a W8 write changed besides the returned prefs (the route's after-commit work). */
export interface TrainPrefsEffects {
  prefs: TrainPrefs;
  /** The stored zone changed. */
  timeZoneChanged: boolean;
  /** The derived reminder minute before and after (null when the member has no notification preferences saved). */
  reminder: { previous: number | null; next: number | null } | null;
}

/** The six fields as Settings › Training and GET /api/train/prefs show them (one PK read; defaults without a row). */
export async function readTrainPrefs(viewer: Viewer, deps: TrainDeps = trainDeps()): Promise<TrainPrefs> {
  const profile = await readProfile(deps.db, viewer);
  return {
    timeZone: timeZoneOf(viewer),
    dayStartHour: profile.dayStartHour,
    releaseHour: profile.releaseHour,
    bankDailyCap: profile.bankDailyCap,
    newPerDay: profile.newPerDay,
    autoGrade: profile.autoGrade,
  };
}

export async function updatePrefs(viewer: Viewer, patch: TrainPrefsPatch, deps: TrainDeps = trainDeps(), now?: Date): Promise<TrainPrefs> {
  return (await updatePrefsWithEffects(viewer, patch, deps, now)).prefs;
}

type SettingsRow = { prefs: unknown; reminderUtcMinute: number | null };

export async function updatePrefsWithEffects(
  viewer: Viewer,
  patch: TrainPrefsPatch,
  deps: TrainDeps,
  /** The request's clock (route ctx.now); required when the patch changes the zone (the derived minutes need it). */
  now?: Date,
): Promise<TrainPrefsEffects> {
  const seeded = await readProfile(deps.db, viewer);
  return deps.tx(async (db) => {
    if (!seeded.exists) await db.$executeRaw(insertProfileSql(viewer.id, seeded));
    const rows = await db.$queryRaw<Parameters<typeof profileOfRow>[0][]>(Prisma.sql`${profileSql(viewer.id)} FOR UPDATE`);
    const current = rows[0] ? profileOfRow(rows[0]) : seeded;
    const next = {
      dayStartHour: patch.dayStartHour ?? current.dayStartHour,
      releaseHour: patch.releaseHour ?? current.releaseHour,
      bankDailyCap: patch.bankDailyCap ?? current.bankDailyCap,
      newPerDay: patch.newPerDay ?? current.newPerDay,
      autoGrade: patch.autoGrade ?? current.autoGrade,
    };
    if (next.newPerDay > next.bankDailyCap) {
      throw new DataError("validation_failed", {
        fields: { newPerDay: `At most the daily cap (${next.bankDailyCap})` },
        details: { reason: "new_per_day_above_cap" },
      });
    }
    let timeZone = timeZoneOf(viewer);
    const timeZoneChanged = !!patch.timeZone && patch.timeZone !== timeZone;
    let reminder: TrainPrefsEffects["reminder"] = null;
    if (patch.timeZone) {
      await db.$executeRaw(Prisma.sql`UPDATE users SET "timeZone" = ${patch.timeZone}, "updatedAt" = ${NOW_UTC} WHERE id = ${viewer.id}`);
      timeZone = patch.timeZone;
    }
    if (timeZoneChanged) {
      const settings = await db.$queryRaw<SettingsRow[]>(
        Prisma.sql`SELECT prefs, "reminderUtcMinute" FROM user_settings WHERE "userId" = ${viewer.id} AND prefs ? 'notifications' FOR UPDATE`,
      );
      const row = settings[0];
      if (row) {
        if (!now) throw new Error("updatePrefs: a time-zone change needs the request's clock");
        const stored = (row.prefs as { notifications?: unknown } | null)?.notifications ?? {};
        const values = deriveNotificationColumns(NotificationPrefs.parse(stored), timeZone, now);
        await db.$executeRaw(Prisma.sql`UPDATE user_settings SET ${Prisma.join(derivedSetItems(values), ", ")} WHERE "userId" = ${viewer.id}`);
        reminder = { previous: row.reminderUtcMinute === null ? null : Number(row.reminderUtcMinute), next: values.reminderUtcMinute };
      }
    }
    const sets: Prisma.Sql[] = [];
    if (patch.dayStartHour !== undefined) sets.push(Prisma.sql`"dayStartHour" = ${next.dayStartHour}::smallint`);
    if (patch.releaseHour !== undefined) sets.push(Prisma.sql`"releaseHour" = ${next.releaseHour}::smallint`);
    if (patch.bankDailyCap !== undefined) sets.push(Prisma.sql`"bankDailyCap" = ${next.bankDailyCap}::smallint`);
    if (patch.newPerDay !== undefined) sets.push(Prisma.sql`"newPerDay" = ${next.newPerDay}::smallint`);
    if (patch.autoGrade !== undefined) sets.push(Prisma.sql`"autoGrade" = ${next.autoGrade}`);
    if (sets.length) {
      await db.$executeRaw(Prisma.sql`UPDATE training_profiles SET ${Prisma.join(sets, ", ")}, "updatedAt" = ${NOW_UTC} WHERE "userId" = ${viewer.id}`);
    }
    return { prefs: { timeZone, ...next }, timeZoneChanged, reminder };
  });
}
