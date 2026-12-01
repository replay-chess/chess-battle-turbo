// Pure parts of the preferences use cases (phase-09 plan §7.1 ME-3a/b, §12.2 preferences): the tolerant reader, the
// patch split, the merge rules the statement runs, the statement's shape and the derived columns. The statements
// against Postgres are test/prefs.int.test.ts; the route on Postgres is apps/web/test/api/preferences.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PREFS_MAX_BYTES, PrefsPatchBody, PreferencesV1 } from "@repo/contracts/http/preferences";
import { DERIVED_COLUMNS, DERIVED_SOURCES, deriveColumns, derivedColumnsTouched, sectionsOf } from "./deriveColumns";
import { prefsDataOf, preferencesSql, prefsVersionSql, readPreferences } from "./getPreferences";
import { isEmptyPatch, mergeStoredPrefs, patchPreferencesSql, playPatchParts } from "./patchPreferences";

describe("prefs: reading a stored document", () => {
  it("no row → the zod defaults, version 0, updatedAt null", () => {
    const d = prefsDataOf(undefined);
    assert.deepEqual(d, { prefs: PreferencesV1.parse({}), version: 0, updatedAt: null });
    assert.deepEqual(d.prefs.play, {});
    assert.equal(d.prefs.v, 1);
  });

  it("a row: play leaves kept, version and updatedAt as ISO", () => {
    const d = prefsDataOf({
      prefs: { v: 1, play: { botStrength: 1600, tc: "5+3", lastTab: "online" } },
      version: 7,
      updatedAt: new Date("2026-11-18T09:30:00.000Z"),
    });
    assert.deepEqual(d.prefs.play, { botStrength: 1600, tc: "5+3", lastTab: "online" });
    assert.equal(d.version, 7);
    assert.equal(d.updatedAt, "2026-11-18T09:30:00.000Z");
  });

  it("tolerant: an invalid play leaf falls back to its default, the other leaves stay; garbage reads as defaults", () => {
    const p = readPreferences({ play: { botStrength: 1000, tc: "7+7", colorBot: "black", friendRated: false, extra: 1 } });
    assert.deepEqual(p.play, { colorBot: "black", friendRated: false });
    assert.deepEqual(readPreferences(null), PreferencesV1.parse({}));
    assert.deepEqual(readPreferences([1, 2]), PreferencesV1.parse({}));
    assert.deepEqual(readPreferences({ play: "nope", board: 3 }).play, {});
  });

  it("tolerant: another phase's sections are read permissively (their leaves pass through)", () => {
    const p = readPreferences({ board: { theme: "walnut", coords: "outside" }, notifications: { reminderTime: "19:00" } });
    assert.deepEqual(p.board, { theme: "walnut", coords: "outside" });
    assert.deepEqual(p.notifications, { reminderTime: "19:00" });
  });

  it("the read and the probe are one parameterised statement on the primary key", () => {
    const read = preferencesSql(42n);
    assert.match(read.text, /FROM user_settings WHERE "userId" = \$1/);
    assert.deepEqual(read.values, [42n]);
    assert.match(prefsVersionSql(42n).text, /SELECT "prefsVersion" AS version FROM user_settings WHERE "userId" = \$1/);
  });
});

describe("prefs: the patch", () => {
  it("the contract strips unknown keys and other sections; an invalid botStrength is refused", () => {
    const body = PrefsPatchBody.parse({
      patch: { play: { botStrength: 1600, colour: "w", tc: null }, board: { theme: "walnut" }, junk: true },
      baseVersion: 3,
      extra: "x",
    });
    assert.deepEqual(body, { patch: { play: { botStrength: 1600, tc: null } }, baseVersion: 3 });
    assert.equal(PrefsPatchBody.safeParse({ patch: { play: { botStrength: 1500 } }, baseVersion: 0 }).success, false);
    assert.equal(PrefsPatchBody.safeParse({ patch: { play: { tc: "4+2" } }, baseVersion: 0 }).success, false);
    assert.equal(PrefsPatchBody.safeParse({ patch: {}, baseVersion: -1 }).success, false);
  });

  it("playPatchParts: values set, null resets, undefined ignored", () => {
    assert.deepEqual(playPatchParts({ botStrength: 1600, lastTab: "bot", tc: null, colorBot: undefined, friendRated: false }), {
      set: { botStrength: 1600, lastTab: "bot", friendRated: false },
      reset: ["tc"],
    });
    assert.deepEqual(playPatchParts(undefined), { set: {}, reset: [] });
    assert.equal(isEmptyPatch({}), true);
    assert.equal(isEmptyPatch({ play: {} }), true);
    assert.equal(isEmptyPatch({ play: { tc: null } }), false);
  });

  it("merge: per leaf; nulls remove; other sections and unknown keys stay; v defaulted", () => {
    const stored = { board: { theme: "walnut" }, training: { weakness: { months: 6 } }, play: { tc: "3+2", botStrength: 800, legacy: "keep" } };
    const merged = mergeStoredPrefs(stored, { play: { botStrength: 1600, tc: null, lastTab: "bot" } });
    assert.deepEqual(merged, {
      v: 1,
      board: { theme: "walnut" },
      training: { weakness: { months: 6 } },
      play: { botStrength: 1600, legacy: "keep", lastTab: "bot" },
    });
    assert.deepEqual(mergeStoredPrefs(null, { play: { tc: "10+0" } }), { v: 1, play: { tc: "10+0" } });
    assert.deepEqual(mergeStoredPrefs({ v: 1, play: [] }, { play: { tc: "10+0" } }), { v: 1, play: { tc: "10+0" } });
  });

  it("the statement: one upsert, version + 1, leaves as one jsonb parameter, resets as text[]", () => {
    const sql = patchPreferencesSql(9n, { play: { botStrength: 1600, colorBot: null } });
    assert.match(sql.text, /INSERT INTO user_settings/);
    assert.match(sql.text, /ON CONFLICT \("userId"\) DO UPDATE SET/);
    assert.match(sql.text, /"prefsVersion" = user_settings\."prefsVersion" \+ 1/);
    assert.match(sql.text, /RETURNING prefs, "prefsVersion" AS version, "updatedAt"/);
    assert.equal((sql.text.match(/;/g) ?? []).length, 0, "a single statement");
    assert.ok(sql.values.includes('{"botStrength":1600}'));
    assert.ok(sql.values.some((v) => Array.isArray(v) && v.length === 1 && v[0] === "colorBot"));
    assert.doesNotMatch(sql.text, /reminderUtcMinute|emailOptIns/, "a play patch leaves the derived columns alone");
  });

  it("budget: the largest play section plus empty foreign sections answers within PREFS_MAX_BYTES", () => {
    const worst = prefsDataOf({
      prefs: {
        v: 1,
        play: { lastTab: "friend", tc: "15+10", botStrength: 2000, friendStart: "legend", friendRated: false, onlinePosition: "legend", colorBot: "random", colorOnline: "random" },
      },
      version: 2_147_483_647,
      updatedAt: new Date("2026-11-18T09:30:00.000Z"),
    });
    const bytes = Buffer.byteLength(JSON.stringify({ data: worst }));
    assert.ok(bytes <= PREFS_MAX_BYTES, `${bytes} B`);
  });
});

describe("prefs: derived columns", () => {
  it("every derived column reads the notifications section; a play patch touches none", () => {
    assert.deepEqual([...DERIVED_COLUMNS].sort(), ["emailOptIns", "quietEndUtcMinute", "quietStartUtcMinute", "reminderUtcMinute"]);
    for (const c of DERIVED_COLUMNS) assert.equal(DERIVED_SOURCES[c], "notifications");
    const patch = { play: { botStrength: 1600 as const } };
    assert.deepEqual(sectionsOf(patch), ["play"]);
    assert.deepEqual(derivedColumnsTouched(patch), []);
    assert.deepEqual(deriveColumns(patch), []);
    assert.deepEqual(sectionsOf({}), []);
  });

  it("a section that feeds a derived column without a registered rule fails loudly (never a stale column)", () => {
    const widened = { notifications: { reminderTime: "19:00" } } as unknown as Parameters<typeof deriveColumns>[0];
    assert.deepEqual(derivedColumnsTouched(widened), ["reminderUtcMinute", "quietStartUtcMinute", "quietEndUtcMinute", "emailOptIns"]);
    assert.throws(() => deriveColumns(widened), /reminderUtcMinute is derived from a section this patch writes/);
  });
});
