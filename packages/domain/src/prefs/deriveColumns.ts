// The `user_settings` columns derived from `prefs` (data-model §5.2, phase-09 plan §6.2, phase-10 plan §8.10): the
// worker's reminder, digest and dispatch jobs read `reminderUtcMinute`, `quietStartUtcMinute`, `quietEndUtcMinute`,
// `emailOptIns` and `pushOptIns`, so they never parse JSON. Every one of them is computed from the `notifications`
// section plus `users."timeZone"`, so a PATCH recomputes them only when it writes that section, in the same write as
// the merge (patchPreferences.ts); P5's W8 recomputes them when the zone changes (WEB/lib/train/prefs.server.ts).
//
// The values come from one function the caller injects (`DeriveNotificationColumns`; the web passes
// `WEB/lib/prefs/derived.ts#deriveNotificationColumns`, the one implementation the B12 backfill and the planner's DST
// slice use too). This module only turns them into SET items: @repo/domain cannot import the web app.
import { Prisma } from "@repo/db";
import type { NotificationPrefs, PreferencesV1Patch } from "@repo/contracts/http/preferences";

/** The derived columns of `user_settings` (M9 + M10's `pushOptIns`). */
export const DERIVED_COLUMNS = ["reminderUtcMinute", "quietStartUtcMinute", "quietEndUtcMinute", "emailOptIns", "pushOptIns"] as const;
export type DerivedColumn = (typeof DERIVED_COLUMNS)[number];

/** A top-level section of PreferencesV1. */
export type PrefsSection = "board" | "pieces" | "sound" | "appearance" | "notifications" | "ai" | "play";

/** The section each derived column is computed from (the time zone is a users column, read by the derivation). */
export const DERIVED_SOURCES: Readonly<Record<DerivedColumn, PrefsSection>> = {
  reminderUtcMinute: "notifications",
  quietStartUtcMinute: "notifications",
  quietEndUtcMinute: "notifications",
  emailOptIns: "notifications",
  pushOptIns: "notifications",
};

/** The values of every derived column for one member. */
export interface DerivedValues {
  reminderUtcMinute: number | null;
  quietStartUtcMinute: number | null;
  quietEndUtcMinute: number | null;
  emailOptIns: string[];
  pushOptIns: string[];
}

/** The derivation the caller injects: the parsed section (defaults applied), the member's IANA zone, the instant. */
export type DeriveNotificationColumns = (notifications: NotificationPrefs, timeZone: string, now: Date) => DerivedValues;

/** The sections a patch writes (a section key present with a value). */
export function sectionsOf(patch: PreferencesV1Patch): PrefsSection[] {
  return (Object.keys(patch) as PrefsSection[]).filter((section) => patch[section as keyof PreferencesV1Patch] !== undefined);
}

/** The derived columns whose source section the patch writes. */
export function derivedColumnsTouched(patch: PreferencesV1Patch): DerivedColumn[] {
  const written = new Set(sectionsOf(patch));
  return DERIVED_COLUMNS.filter((column) => written.has(DERIVED_SOURCES[column]));
}

const smallint = (v: number | null) => (v === null ? Prisma.sql`NULL` : Prisma.sql`${v}::smallint`);

/** The SET items for every derived column (`"col" = value`), in DERIVED_COLUMNS order. */
export function derivedSetItems(values: DerivedValues): Prisma.Sql[] {
  return [
    Prisma.sql`"reminderUtcMinute" = ${smallint(values.reminderUtcMinute)}`,
    Prisma.sql`"quietStartUtcMinute" = ${smallint(values.quietStartUtcMinute)}`,
    Prisma.sql`"quietEndUtcMinute" = ${smallint(values.quietEndUtcMinute)}`,
    Prisma.sql`"emailOptIns" = ${values.emailOptIns}::text[]`,
    Prisma.sql`"pushOptIns" = ${values.pushOptIns}::text[]`,
  ];
}
