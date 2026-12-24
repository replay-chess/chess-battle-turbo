// ME-3b `PATCH /api/me/preferences` (phase-09 plan §5.4 prefs row, §7.1 ME-3b; phase-10 plan §5.3, §7.3 ME-3b, §8.10):
// THE writer of `user_settings.prefs`. Per-leaf last write wins, never 412, `"prefsVersion" + 1` in the same write,
// upsert on the first write. Two paths:
//
//   - a patch without `notifications` (Play hub, Board, Pieces, Sounds, Appearance): ONE statement,
//     `INSERT … ON CONFLICT ("userId") DO UPDATE`, whose merge runs inside Postgres on the row it has locked, so two
//     devices writing different leaves at the same moment both keep their leaf (no read-modify-write window in the
//     application) and the later write of the same leaf wins. No derived column changes.
//   - a patch that writes `notifications`: the derived columns (deriveColumns.ts) need the merged section and
//     `users."timeZone"`, which only TypeScript can turn into UTC minutes (Intl). So: one read (prefs, version, zone),
//     the merge and the derivation in TS, then one conditional upsert `WHERE "prefsVersion" = <the version read>`; a
//     concurrent write in between makes it return no row and the whole step is retried on the fresh row (optimistic,
//     no lost leaf). Two statements on the primary keys, no transaction needed.
//
// Merge rules (the contract stripped unknown sections and keys and refused type errors before this runs):
//   - a leaf with a value replaces the stored leaf (objects merge per key, at any depth);
//   - `null` removes the stored leaf (P9's `play` resets: it reads as the hub default again; P10 leaves have no null);
//   - an absent leaf, every other section and every unknown key in the stored JSON stay as they are;
//   - `v: 1` is added when the stored document has no `v`.
//
// An empty patch (nothing to set or reset) writes nothing: it answers the current state and reports `changed: false`,
// so the route neither bumps the version nor emits `prefs:updated`.
import { Prisma } from "@repo/db";
import type { SqlClient } from "@repo/db/live";
import { NotificationPrefs, type PlayPrefsPatch, type PreferencesV1Patch, type PrefsData } from "@repo/contracts/http/preferences";
import { derivedSetItems, type DeriveNotificationColumns, type DerivedValues } from "./deriveColumns";
import { PREFS_COLUMNS, getPreferences, prefsDataOf, type PrefsRow } from "./getPreferences";

export interface PlayPatchParts {
  /** Leaves to write (key → value). */
  set: Record<string, string | number | boolean>;
  /** Leaves to remove (`null` in the patch). */
  reset: string[];
}

/** The flat P10 sections the one-statement path merges in SQL (their leaves are scalars). */
const FLAT_SECTIONS = ["board", "pieces", "sound", "appearance", "ai"] as const;
type FlatSection = (typeof FLAT_SECTIONS)[number];

/**
 * What is written: the patch with the instant of an AI-permission answer added. The server's clock dates the answer
 * (a proof of when the member agreed), never the client's, so `ai.at` is not part of the wire patch.
 */
export type StoredPrefsPatch = Omit<PreferencesV1Patch, "ai"> & { ai?: NonNullable<PreferencesV1Patch["ai"]> & { at?: string } };

export function stampAiAnswer(patch: PreferencesV1Patch, now: Date): StoredPrefsPatch {
  return patch.ai === undefined ? patch : { ...patch, ai: { ...patch.ai, at: now.toISOString() } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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

/** The leaves a flat section of the patch sets (undefined dropped). */
export function sectionSets(patch: StoredPrefsPatch, section: FlatSection): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [leaf, value] of Object.entries((patch[section] ?? {}) as Record<string, unknown>)) {
    if (value !== undefined && value !== null) out[leaf] = value;
  }
  return out;
}

function hasLeaf(value: unknown): boolean {
  if (value === undefined) return false;
  if (!isRecord(value)) return true;
  return Object.values(value).some(hasLeaf);
}

/** True when the patch would change nothing (no leaf to set or reset in any section). */
export function isEmptyPatch(patch: StoredPrefsPatch): boolean {
  return !Object.values(patch).some(hasLeaf);
}

/** True when the patch writes the `notifications` section (the derived columns follow it). */
export function writesNotifications(patch: StoredPrefsPatch): boolean {
  return hasLeaf(patch.notifications);
}

/** Deep merge per leaf: objects merge per key, `null` removes, scalars and arrays replace, `undefined` is ignored. */
function mergeInto(stored: unknown, patch: Record<string, unknown>): Record<string, unknown> {
  const base: Record<string, unknown> = isRecord(stored) ? { ...stored } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (value === null) delete base[key];
    else if (isRecord(value)) base[key] = mergeInto(base[key], value);
    else base[key] = Array.isArray(value) ? [...value] : value;
  }
  return base;
}

/**
 * The pure merge, with the statements' semantics (unit tests and the notifications path use it; the one-statement path
 * runs the same rules in SQL): every written leaf set or removed, everything else kept, `v` defaulted.
 */
export function mergeStoredPrefs(stored: unknown, patch: StoredPrefsPatch): Record<string, unknown> {
  const doc: Record<string, unknown> = isRecord(stored) ? { ...stored } : {};
  const merged = mergeInto(doc, patch as Record<string, unknown>);
  // P9 behaviour kept: a play patch always leaves an object behind, even when every leaf was reset.
  if (patch.play !== undefined && !isRecord(merged.play)) merged.play = {};
  return { v: 1, ...merged };
}

const DOC = Prisma.sql`(jsonb_build_object('v', 1) || CASE WHEN jsonb_typeof(user_settings.prefs) = 'object' THEN user_settings.prefs ELSE '{}'::jsonb END)`;

function storedSection(name: string): Prisma.Sql {
  const key = Prisma.raw(`'${name}'`);
  return Prisma.sql`CASE WHEN jsonb_typeof(user_settings.prefs -> ${key}) = 'object' THEN user_settings.prefs -> ${key} ELSE '{}'::jsonb END`;
}

/** The ONE statement of a patch without `notifications` (upsert; the version bump in the same write). */
export function patchPreferencesSql(userId: bigint, patch: StoredPrefsPatch): Prisma.Sql {
  if (writesNotifications(patch)) throw new Error("patchPreferencesSql: a notifications patch takes the derived path (patchPreferences)");
  let doc = DOC;
  for (const section of FLAT_SECTIONS) {
    const sets = sectionSets(patch, section);
    if (!Object.keys(sets).length) continue;
    doc = Prisma.sql`jsonb_set(${doc}, ${Prisma.raw(`'{${section}}'`)}, ${storedSection(section)} || ${JSON.stringify(sets)}::jsonb, true)`;
  }
  if (patch.play !== undefined) {
    const { set, reset } = playPatchParts(patch.play);
    doc = Prisma.sql`jsonb_set(${doc}, '{play}', (${storedSection("play")} || ${JSON.stringify(set)}::jsonb) - ${reset}::text[], true)`;
  }
  const inserted = JSON.stringify(mergeStoredPrefs(null, patch));
  return Prisma.sql`
    INSERT INTO user_settings ("userId", prefs, "prefsVersion", "updatedAt")
    VALUES (${userId}, ${inserted}::jsonb, 1, (now() AT TIME ZONE 'UTC'))
    ON CONFLICT ("userId") DO UPDATE SET
      prefs = ${doc},
      "prefsVersion" = user_settings."prefsVersion" + 1,
      "updatedAt" = (now() AT TIME ZONE 'UTC')
    RETURNING ${PREFS_COLUMNS}`;
}

/** What the notifications path reads first: the stored row (or none) and the member's zone. */
export interface PrefsWriteBase {
  timeZone: string;
  prefs: unknown;
  /** 0 without a row. */
  version: number;
  reminderUtcMinute: number | null;
  hasRow: boolean;
}

export function prefsWriteBaseSql(userId: bigint): Prisma.Sql {
  return Prisma.sql`
    SELECT u."timeZone" AS "timeZone", s.prefs, s."prefsVersion" AS version, s."reminderUtcMinute" AS "reminderUtcMinute",
      (s."userId" IS NOT NULL) AS "hasRow"
    FROM users u LEFT JOIN user_settings s ON s."userId" = u.id
    WHERE u.id = ${userId}`;
}

/** The conditional upsert of the notifications path: the merged document and the derived columns, if the version held. */
export function patchPreferencesDerivedSql(userId: bigint, merged: Record<string, unknown>, derived: DerivedValues, baseVersion: number): Prisma.Sql {
  const doc = JSON.stringify(merged);
  const smallint = (v: number | null) => (v === null ? Prisma.sql`NULL` : Prisma.sql`${v}::smallint`);
  return Prisma.sql`
    INSERT INTO user_settings ("userId", prefs, "prefsVersion", "updatedAt", "reminderUtcMinute", "quietStartUtcMinute",
      "quietEndUtcMinute", "emailOptIns", "pushOptIns")
    VALUES (${userId}, ${doc}::jsonb, 1, (now() AT TIME ZONE 'UTC'), ${smallint(derived.reminderUtcMinute)},
      ${smallint(derived.quietStartUtcMinute)}, ${smallint(derived.quietEndUtcMinute)}, ${derived.emailOptIns}::text[],
      ${derived.pushOptIns}::text[])
    ON CONFLICT ("userId") DO UPDATE SET
      prefs = ${doc}::jsonb,
      "prefsVersion" = user_settings."prefsVersion" + 1,
      "updatedAt" = (now() AT TIME ZONE 'UTC'),
      ${Prisma.join(derivedSetItems(derived), ", ")}
    WHERE user_settings."prefsVersion" = ${baseVersion}
    RETURNING ${PREFS_COLUMNS}`;
}

export interface PatchPreferencesOptions {
  /** Required when the patch writes `notifications` (WEB/lib/prefs/derived.ts `deriveNotificationColumns`). */
  derive?: DeriveNotificationColumns;
  /** The instant the derivation is computed for and an AI-permission answer is dated with (defaults to now). */
  now?: Date;
}

export interface PatchPreferencesResult {
  data: PrefsData;
  /** False for an empty patch (nothing written, no version bump, nothing to emit). */
  changed: boolean;
  /** The notifications path only: the derived columns written and the reminder minute stored before. */
  derived: { values: DerivedValues; previousReminderUtcMinute: number | null } | null;
}

/** How many times the notifications path re-reads after a concurrent write moved the version. */
export const DERIVED_WRITE_ATTEMPTS = 5;

function toInt(value: unknown): number {
  const n = typeof value === "bigint" ? Number(value) : Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/**
 * The write. One statement (or one read for an empty patch) without `notifications`; a read and a conditional upsert
 * (retried on a concurrent write) with it.
 */
export async function patchPreferences(
  db: SqlClient,
  userId: bigint,
  wire: PreferencesV1Patch,
  options: PatchPreferencesOptions = {},
): Promise<PatchPreferencesResult> {
  const patch = stampAiAnswer(wire, options.now ?? new Date());
  if (isEmptyPatch(patch)) return { data: await getPreferences(db, userId), changed: false, derived: null };
  if (!writesNotifications(patch)) {
    const rows = await db.$queryRaw<PrefsRow[]>(patchPreferencesSql(userId, patch));
    const row = rows[0];
    if (!row) throw new Error("patchPreferences: the upsert returned no row");
    return { data: prefsDataOf(row), changed: true, derived: null };
  }
  const derive = options.derive;
  if (!derive) throw new Error("patchPreferences: a notifications patch needs the derivation (options.derive)");
  for (let attempt = 0; attempt < DERIVED_WRITE_ATTEMPTS; attempt++) {
    const bases = await db.$queryRaw<Record<string, unknown>[]>(prefsWriteBaseSql(userId));
    const b = bases[0];
    if (!b) throw new Error("patchPreferences: no such user");
    const base: PrefsWriteBase = {
      timeZone: typeof b.timeZone === "string" && b.timeZone ? b.timeZone : "UTC",
      prefs: b.prefs ?? {},
      version: b.hasRow ? toInt(b.version) : 0,
      reminderUtcMinute: b.reminderUtcMinute === null || b.reminderUtcMinute === undefined ? null : toInt(b.reminderUtcMinute),
      hasRow: b.hasRow === true,
    };
    const merged = mergeStoredPrefs(base.prefs, patch);
    const values = derive(NotificationPrefs.parse(merged.notifications ?? {}), base.timeZone, options.now ?? new Date());
    const rows = await db.$queryRaw<PrefsRow[]>(patchPreferencesDerivedSql(userId, merged, values, base.version));
    const row = rows[0];
    if (row) return { data: prefsDataOf(row), changed: true, derived: { values, previousReminderUtcMinute: base.reminderUtcMinute } };
  }
  throw new Error("patchPreferences: concurrent writes kept moving the version; giving up");
}
