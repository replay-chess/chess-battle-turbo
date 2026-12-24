// Pure parts of the preferences use cases (phase-09 plan §7.1 ME-3a/b, §12.2 preferences): the tolerant reader, the
// patch split, the merge rules the statement runs, the statement's shape and the derived columns. The statements
// against Postgres are test/prefs.int.test.ts; the route on Postgres is apps/web/test/api/preferences.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PREFS_MAX_BYTES, PrefsPatchBody, PreferencesV1 } from "@repo/contracts/http/preferences";
import { DERIVED_COLUMNS, DERIVED_SOURCES, derivedColumnsTouched, derivedSetItems, sectionsOf } from "./deriveColumns";
import { prefsDataOf, preferencesSql, prefsVersionSql, readPreferences } from "./getPreferences";
import {
  isEmptyPatch,
  mergeStoredPrefs,
  patchPreferences,
  patchPreferencesDerivedSql,
  patchPreferencesSql,
  stampAiAnswer,
  playPatchParts,
  prefsWriteBaseSql,
  writesNotifications,
} from "./patchPreferences";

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

  // P10 replaced P9's permissive placeholders for these sections with typed schemas (CT/http/preferences.ts, phase-10
  // §7.2): a stored leaf is kept, a missing or invalid one reads its default, an unknown one is not returned.
  it("tolerant: P10's sections keep their stored leaves and default the rest", () => {
    const defaults = PreferencesV1.parse({});
    const p = readPreferences({ board: { theme: "walnut", coords: "outside", bogus: 1 }, notifications: { reminderTime: "19:00" } });
    assert.deepEqual(p.board, { ...defaults.board, theme: "walnut", coords: "outside" });
    assert.equal(p.notifications.reminderTime, "19:00");
    assert.deepEqual(p.pieces, defaults.pieces);
  });

  it("the read and the probe are one parameterised statement on the primary key", () => {
    const read = preferencesSql(42n);
    assert.match(read.text, /FROM user_settings WHERE "userId" = \$1/);
    assert.deepEqual(read.values, [42n]);
    assert.match(prefsVersionSql(42n).text, /SELECT "prefsVersion" AS version FROM user_settings WHERE "userId" = \$1/);
  });
});

describe("prefs: the patch", () => {
  // P10 (phase-10 §7.2) widened the patch to its sections, so `board` is kept; unknown keys and sections still go.
  it("the contract strips unknown keys and sections; an invalid botStrength is refused", () => {
    const body = PrefsPatchBody.parse({
      patch: { play: { botStrength: 1600, colour: "w", tc: null }, board: { theme: "walnut", bogus: 1 }, junk: true },
      baseVersion: 3,
      extra: "x",
    });
    assert.deepEqual(body, { patch: { play: { botStrength: 1600, tc: null }, board: { theme: "walnut" } }, baseVersion: 3 });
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

describe("prefs: P10 sections (phase-10 §5.3, §8.10)", () => {
  it("isEmptyPatch / writesNotifications look at every section, at any depth", () => {
    assert.equal(isEmptyPatch({ board: {} }), true);
    assert.equal(isEmptyPatch({ notifications: { channels: {} } }), true);
    assert.equal(isEmptyPatch({ board: { theme: "walnut" } }), false);
    assert.equal(isEmptyPatch({ notifications: { channels: { challenge: { push: false } } } }), false);
    assert.equal(writesNotifications({ board: { theme: "walnut" } }), false);
    assert.equal(writesNotifications({ notifications: { reminderTime: "08:00" } }), true);
  });

  it("merge: deep per leaf in every section; unknown stored keys survive", () => {
    const stored = { v: 1, board: { theme: "graphite", future: 1 }, notifications: { channels: { challenge: { push: true, email: false } }, x: 1 } };
    const merged = mergeStoredPrefs(stored, {
      board: { theme: "walnut" },
      notifications: { channels: { challenge: { email: true } }, quietHours: { enabled: false } },
    });
    assert.deepEqual(merged, {
      v: 1,
      board: { theme: "walnut", future: 1 },
      notifications: { channels: { challenge: { push: true, email: true } }, x: 1, quietHours: { enabled: false } },
    });
  });

  it("a flat-section patch is still ONE statement: jsonb_set per section with the leaves as one jsonb parameter", () => {
    const sql = patchPreferencesSql(9n, { board: { theme: "walnut", coords: "outside" }, sound: { volume: 0 } });
    assert.match(sql.text, /jsonb_set\(.*'\{board\}'/s);
    assert.match(sql.text, /'\{sound\}'/);
    assert.doesNotMatch(sql.text, /'\{pieces\}'|'\{play\}'/, "only the written sections");
    assert.ok(sql.values.includes('{"theme":"walnut","coords":"outside"}'));
    assert.ok(sql.values.includes('{"volume":0}'));
    assert.equal((sql.text.match(/;/g) ?? []).length, 0);
    assert.throws(() => patchPreferencesSql(9n, { notifications: { reminderTime: "08:00" } }), /derived path/);
  });

  it("the AI permission: read with defaults, the answer dated by the server, a flat section of the one statement", () => {
    assert.deepEqual(prefsDataOf(undefined).prefs.ai, { permission: "unset", version: 0, at: null });
    const at = "2026-12-24T10:00:00.000Z";
    const patch = stampAiAnswer({ ai: { permission: "allowed", version: 1 } }, new Date(at));
    assert.deepEqual(patch.ai, { permission: "allowed", version: 1, at });
    const sql = patchPreferencesSql(9n, patch);
    assert.match(sql.text, /'\{ai\}'/);
    assert.ok(sql.values.includes(`{"permission":"allowed","version":1,"at":"${at}"}`));
    assert.deepEqual(readPreferences(mergeStoredPrefs({ v: 1 }, patch)).ai, { permission: "allowed", version: 1, at });
    const board = { board: { theme: "walnut" } } as const;
    assert.equal(stampAiAnswer(board, new Date(at)), board, "another section's patch is untouched");
  });

  it("the notifications path: a read of prefs + zone, then a conditional upsert with every derived column", () => {
    assert.match(prefsWriteBaseSql(4n).text, /FROM users u LEFT JOIN user_settings s ON s."userId" = u.id/);
    const values = { reminderUtcMinute: 810, quietStartUtcMinute: 1_050, quietEndUtcMinute: 150, emailOptIns: ["WEEKLY_PROGRESS"], pushOptIns: ["CHALLENGE"] };
    const sql = patchPreferencesDerivedSql(4n, { v: 1 }, values, 7);
    assert.match(sql.text, /WHERE user_settings."prefsVersion" = \$\d+/);
    for (const c of DERIVED_COLUMNS) assert.match(sql.text, new RegExp(`"${c}"`));
    assert.ok(sql.values.includes(7));
    assert.ok(sql.values.includes(810));
  });

  it("the notifications path retries on a moved version and passes the merged section + zone to the derivation", async () => {
    const queries: string[] = [];
    let reads = 0;
    const db = {
      async $queryRaw<T>(q: { text: string; values: unknown[] }): Promise<T> {
        queries.push(q.text.trim().slice(0, 12));
        if (/FROM users u LEFT JOIN/.test(q.text)) {
          reads++;
          return [{ timeZone: "Asia/Kolkata", prefs: { v: 1 }, version: reads, reminderUtcMinute: 900, hasRow: true }] as T;
        }
        // The first conditional upsert loses the race (no row), the second lands.
        return (reads === 1 ? [] : [{ prefs: { v: 1, notifications: { reminderTime: "08:00" } }, version: 3, updatedAt: new Date(0) }]) as T;
      },
      async $executeRaw() {
        return 0;
      },
    };
    const seen: { tz: string; time: string }[] = [];
    const out = await patchPreferences(db as never, 4n, { notifications: { reminderTime: "08:00" } }, {
      now: new Date("2026-12-02T10:00:00Z"),
      derive: (n, tz) => {
        seen.push({ tz, time: n.reminderTime });
        return { reminderUtcMinute: 150, quietStartUtcMinute: null, quietEndUtcMinute: null, emailOptIns: [], pushOptIns: [] };
      },
    });
    assert.equal(reads, 2, "re-read after the lost race");
    assert.deepEqual(seen, [{ tz: "Asia/Kolkata", time: "08:00" }, { tz: "Asia/Kolkata", time: "08:00" }]);
    assert.equal(out.changed, true);
    assert.equal(out.data.version, 3);
    assert.deepEqual(out.derived, { values: { reminderUtcMinute: 150, quietStartUtcMinute: null, quietEndUtcMinute: null, emailOptIns: [], pushOptIns: [] }, previousReminderUtcMinute: 900 });
    await assert.rejects(patchPreferences(db as never, 4n, { notifications: { reminderTime: "08:00" } }), /needs the derivation/);
  });
});

describe("prefs: derived columns", () => {
  it("every derived column reads the notifications section; a play or board patch touches none", () => {
    assert.deepEqual([...DERIVED_COLUMNS].sort(), ["emailOptIns", "pushOptIns", "quietEndUtcMinute", "quietStartUtcMinute", "reminderUtcMinute"]);
    for (const c of DERIVED_COLUMNS) assert.equal(DERIVED_SOURCES[c], "notifications");
    const patch = { play: { botStrength: 1600 as const } };
    assert.deepEqual(sectionsOf(patch), ["play"]);
    assert.deepEqual(derivedColumnsTouched(patch), []);
    assert.deepEqual(derivedColumnsTouched({ board: { theme: "walnut" } }), []);
    assert.deepEqual(sectionsOf({}), []);
    assert.deepEqual(derivedColumnsTouched({ notifications: { reminderTime: "19:00" } }), [...DERIVED_COLUMNS]);
  });

  it("the SET items: smallint minutes (NULL when off) and text[] opt-ins", () => {
    const items = derivedSetItems({ reminderUtcMinute: null, quietStartUtcMinute: 1_320, quietEndUtcMinute: 480, emailOptIns: [], pushOptIns: ["MISTAKES_DUE"] });
    assert.equal(items.length, DERIVED_COLUMNS.length);
    assert.match(items[0]!.text, /"reminderUtcMinute" = NULL/);
    assert.match(items[1]!.text, /::smallint/);
    assert.match(items[4]!.text, /"pushOptIns" = \$1::text\[\]/);
  });
});
