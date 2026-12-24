// ME-3a `GET /api/me/preferences` and the hub's first paint (phase-09 plan §5.3 "getPlayPrefs", §7.1 ME-3a): the
// member's synced preferences, ONE statement on `user_settings_pkey`. A member without a row (rows are created lazily by
// the first PATCH) reads the zod defaults with version 0 and `updatedAt: null`.
//
// The stored document is read tolerantly, section by section and (for `play`) leaf by leaf: a leaf this release does
// not accept (a newer release's value, a hand edit) falls back to its default instead of failing the read, so one bad
// leaf never locks a member out of the hub. Unknown sections and leaves are not returned (the response is the contract's
// PreferencesV1), but they stay in the row: PATCH merges into the stored JSON and never rewrites it from this view.
import { Prisma } from "@repo/db";
import type { SqlClient } from "@repo/db/live";
import { PlayPrefs, PreferencesV1, type PrefsData } from "@repo/contracts/http/preferences";

/** A `user_settings` row as both statements return it. */
export interface PrefsRow {
  prefs: unknown;
  version: number;
  updatedAt: Date | null;
}

const OTHER_SECTIONS = ["board", "pieces", "sound", "appearance", "notifications", "ai"] as const;
const PLAY_LEAVES = Object.keys(PlayPrefs.shape) as (keyof PlayPrefs)[];

/** The columns both statements select (`updatedAt` is timestamp(3) holding UTC). */
export const PREFS_COLUMNS = Prisma.sql`prefs, "prefsVersion" AS version, "updatedAt"`;

export function preferencesSql(userId: bigint): Prisma.Sql {
  return Prisma.sql`SELECT ${PREFS_COLUMNS} FROM user_settings WHERE "userId" = ${userId}`;
}

/** The ETag probe: the version only (0 without a row). */
export function prefsVersionSql(userId: bigint): Prisma.Sql {
  return Prisma.sql`SELECT "prefsVersion" AS version FROM user_settings WHERE "userId" = ${userId}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A stored document as PreferencesV1: defaults for every missing or invalid section and `play` leaf. */
export function readPreferences(raw: unknown): PreferencesV1 {
  const doc = isRecord(raw) ? raw : {};
  const out = PreferencesV1.parse({});
  for (const section of OTHER_SECTIONS) {
    const parsed = PreferencesV1.shape[section].safeParse(doc[section]);
    // P10 typed the five sections (CT/http/preferences.ts), so the per-section write goes through the record view.
    if (parsed.success) (out as Record<string, unknown>)[section] = parsed.data;
  }
  const play = isRecord(doc.play) ? doc.play : {};
  const kept: Record<string, unknown> = {};
  for (const leaf of PLAY_LEAVES) {
    if (play[leaf] === undefined) continue;
    const parsed = PlayPrefs.shape[leaf].safeParse(play[leaf]);
    if (parsed.success && parsed.data !== undefined) kept[leaf] = parsed.data;
  }
  out.play = PlayPrefs.parse(kept);
  return out;
}

function versionOf(value: unknown): number {
  const n = typeof value === "bigint" ? Number(value) : typeof value === "number" ? value : Number(value ?? 0);
  return Number.isInteger(n) && n >= 0 ? n : 0;
}

/** The DTO of a row (or of no row). */
export function prefsDataOf(row: PrefsRow | undefined): PrefsData {
  if (!row) return { prefs: PreferencesV1.parse({}), version: 0, updatedAt: null };
  return {
    prefs: readPreferences(row.prefs),
    version: versionOf(row.version),
    updatedAt: row.updatedAt ? new Date(row.updatedAt).toISOString() : null,
  };
}

/** ONE statement. */
export async function getPreferences(db: SqlClient, userId: bigint): Promise<PrefsData> {
  const rows = await db.$queryRaw<PrefsRow[]>(preferencesSql(userId));
  return prefsDataOf(rows[0]);
}

/** The current version for the ETag probe (ONE statement; 0 without a row). */
export async function getPrefsVersion(db: SqlClient, userId: bigint): Promise<number> {
  const rows = await db.$queryRaw<{ version: number }[]>(prefsVersionSql(userId));
  return rows[0] ? versionOf(rows[0].version) : 0;
}
