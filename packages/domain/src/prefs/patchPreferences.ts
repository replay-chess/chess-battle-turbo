// ME-3b `PATCH /api/me/preferences` (phase-09 plan §5.4 prefs row, §7.1 ME-3b, §7.5 "Prefs PATCH"; data-model §6
// "Preferences"): per-leaf last write wins, never 412, `"prefsVersion" + 1` in the same statement, upsert on the first
// write. ONE statement: `INSERT … ON CONFLICT ("userId") DO UPDATE`, whose merge runs inside Postgres on the row it has
// locked, so two devices writing different leaves at the same moment both keep their leaf (no read-modify-write window
// in the application), and the later write of the same leaf wins.
//
// Merge rules (PreferencesV1Patch has the `play` section only; other sections and unknown keys were stripped by the
// contract before this runs):
//   - a leaf with a value replaces the stored leaf;
//   - a leaf with `null` removes the stored leaf (it reads as the hub default again);
//   - an absent leaf, every other section and every unknown key in the stored JSON stay as they are (a later phase's
//     sections, written by its own release, survive a P9 write untouched);
//   - `v: 1` is added when the stored document has no `v`.
// The derived columns are recomputed only for the sections the patch writes (deriveColumns.ts: none for `play`).
//
// An empty patch (nothing to set or reset) writes nothing: it answers the current state and reports `changed: false`,
// so the route neither bumps the version nor emits `prefs:updated`.
import { Prisma } from "@repo/db";
import type { SqlClient } from "@repo/db/live";
import type { PlayPrefsPatch, PreferencesV1Patch, PrefsData } from "@repo/contracts/http/preferences";
import { deriveColumns } from "./deriveColumns";
import { PREFS_COLUMNS, getPreferences, prefsDataOf, type PrefsRow } from "./getPreferences";

export interface PlayPatchParts {
  /** Leaves to write (key → value). */
  set: Record<string, string | number | boolean>;
  /** Leaves to remove (`null` in the patch). */
  reset: string[];
}

/** Splits the `play` section of a patch into the leaves to set and the leaves to reset. */
export function playPatchParts(play: PlayPrefsPatch | undefined): PlayPatchParts {
  const set: PlayPatchParts["set"] = {};
  const reset: string[] = [];
  for (const [leaf, value] of Object.entries(play ?? {})) {
    if (value === undefined) continue;
    if (value === null) reset.push(leaf);
    else set[leaf] = value;
  }
  return { set, reset: reset.sort() };
}

/** True when the patch would change nothing (no leaf to set or reset). */
export function isEmptyPatch(patch: PreferencesV1Patch): boolean {
  const { set, reset } = playPatchParts(patch.play);
  return Object.keys(set).length === 0 && reset.length === 0;
}

/**
 * The pure merge, with the statement's semantics (unit tests and the client store use it; the database runs the same
 * rules in SQL): `play` leaves set or removed, everything else kept, `v` defaulted.
 */
export function mergeStoredPrefs(stored: unknown, patch: PreferencesV1Patch): Record<string, unknown> {
  const doc: Record<string, unknown> = typeof stored === "object" && stored !== null && !Array.isArray(stored) ? { ...stored } : {};
  const { set, reset } = playPatchParts(patch.play);
  const current = doc.play;
  const play: Record<string, unknown> = typeof current === "object" && current !== null && !Array.isArray(current) ? { ...current } : {};
  Object.assign(play, set);
  for (const leaf of reset) delete play[leaf];
  return { v: 1, ...doc, play };
}

/** The ONE statement of a PATCH (upsert; the version bump and the derived columns in the same write). */
export function patchPreferencesSql(userId: bigint, patch: PreferencesV1Patch): Prisma.Sql {
  const { set, reset } = playPatchParts(patch.play);
  const setJson = JSON.stringify(set);
  const derived = deriveColumns(patch);
  const derivedSets = derived.length ? Prisma.sql`, ${Prisma.join(derived, ", ")}` : Prisma.empty;
  // The stored document as an object (a non-object value is treated as empty), with `v` defaulted.
  const doc = Prisma.sql`(jsonb_build_object('v', 1) || CASE WHEN jsonb_typeof(user_settings.prefs) = 'object' THEN user_settings.prefs ELSE '{}'::jsonb END)`;
  const storedPlay = Prisma.sql`CASE WHEN jsonb_typeof(user_settings.prefs -> 'play') = 'object' THEN user_settings.prefs -> 'play' ELSE '{}'::jsonb END`;
  return Prisma.sql`
    INSERT INTO user_settings ("userId", prefs, "prefsVersion", "updatedAt")
    VALUES (${userId}, jsonb_build_object('v', 1, 'play', ${setJson}::jsonb), 1, (now() AT TIME ZONE 'UTC'))
    ON CONFLICT ("userId") DO UPDATE SET
      prefs = jsonb_set(${doc}, '{play}', (${storedPlay} || ${setJson}::jsonb) - ${reset}::text[], true),
      "prefsVersion" = user_settings."prefsVersion" + 1,
      "updatedAt" = (now() AT TIME ZONE 'UTC')${derivedSets}
    RETURNING ${PREFS_COLUMNS}`;
}

export interface PatchPreferencesResult {
  data: PrefsData;
  /** False for an empty patch (nothing written, no version bump, nothing to emit). */
  changed: boolean;
}

/** ONE statement (the write, or the read for an empty patch). */
export async function patchPreferences(db: SqlClient, userId: bigint, patch: PreferencesV1Patch): Promise<PatchPreferencesResult> {
  if (isEmptyPatch(patch)) return { data: await getPreferences(db, userId), changed: false };
  const rows = await db.$queryRaw<PrefsRow[]>(patchPreferencesSql(userId, patch));
  const row = rows[0];
  if (!row) throw new Error("patchPreferences: the upsert returned no row");
  return { data: prefsDataOf(row), changed: true };
}
