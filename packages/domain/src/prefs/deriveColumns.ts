// The `user_settings` columns derived from `prefs` (data-model §5.2, phase-09 plan §6.2, api-design ME-3b): the worker's
// reminder and digest jobs read `reminderUtcMinute`, `quietStartUtcMinute`, `quietEndUtcMinute` and `emailOptIns`, so
// they never parse JSON. A PATCH recomputes a derived column only when it writes a section that column reads, in the
// same statement as the merge (patchPreferences.ts).
//
// Every derived column reads the `notifications` section (plus `users."timeZone"`), which Phase 10 owns (phase-10 plan
// §8.10, `lib/prefs/derived.ts`). Phase 9's patch carries the `play` section only (PreferencesV1Patch), so a P9 PATCH
// derives nothing and leaves every derived column exactly as it is: a hub preference change never clears a reminder
// minute or an opt-in list another writer set. Phase 10 adds its sections' rules to DERIVATIONS.
import { Prisma } from "@repo/db";
import type { PreferencesV1Patch } from "@repo/contracts/http/preferences";

/** The derived columns of `user_settings` (M9). */
export const DERIVED_COLUMNS = ["reminderUtcMinute", "quietStartUtcMinute", "quietEndUtcMinute", "emailOptIns"] as const;
export type DerivedColumn = (typeof DERIVED_COLUMNS)[number];

/** A top-level section of PreferencesV1. */
export type PrefsSection = "board" | "pieces" | "sound" | "appearance" | "notifications" | "play";

/** The section each derived column is computed from (the time zone is a users column, read by the derivation). */
export const DERIVED_SOURCES: Readonly<Record<DerivedColumn, PrefsSection>> = {
  reminderUtcMinute: "notifications",
  quietStartUtcMinute: "notifications",
  quietEndUtcMinute: "notifications",
  emailOptIns: "notifications",
};

/** One derived column's SET item, computed from the patch. */
export type Derivation = (patch: PreferencesV1Patch) => Prisma.Sql;

/**
 * The derivations a PATCH can run, by section. Empty in Phase 9: the only section P9 writes (`play`) feeds no derived
 * column. Phase 10 registers the `notifications` rules here (its §8.10 formulas).
 */
export const DERIVATIONS: Readonly<Partial<Record<DerivedColumn, Derivation>>> = {};

/** The sections a patch writes (a section key present with a value). */
export function sectionsOf(patch: PreferencesV1Patch): PrefsSection[] {
  return (Object.keys(patch) as PrefsSection[]).filter((section) => patch[section as keyof PreferencesV1Patch] !== undefined);
}

/** The derived columns whose source section the patch writes. */
export function derivedColumnsTouched(patch: PreferencesV1Patch): DerivedColumn[] {
  const written = new Set(sectionsOf(patch));
  return DERIVED_COLUMNS.filter((column) => written.has(DERIVED_SOURCES[column]));
}

/**
 * The `SET` items the PATCH statement adds for the derived columns (none for a `play`-only patch). A touched column with
 * no registered derivation is a programming error (a section was made writable without its rule), so it throws instead
 * of leaving a stale column behind.
 */
export function deriveColumns(patch: PreferencesV1Patch): Prisma.Sql[] {
  return derivedColumnsTouched(patch).map((column) => {
    const derive = DERIVATIONS[column];
    if (!derive) throw new Error(`deriveColumns: ${column} is derived from a section this patch writes, but has no derivation`);
    return derive(patch);
  });
}
