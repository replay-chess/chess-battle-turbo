// lib/storage/migrate.ts (client data layer §6.5; phase-13 plan §4 S5, §10.1; interface check N4).
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { launchClientEvents } from "@repo/analytics";
import {
  LEGACY_KEYS_REMOVED,
  LEGACY_KEYS_STILL_READ,
  LEGACY_STORAGE_KEYS,
  MIGRATED_KEY,
  RELOADED_KEY,
  WELCOME_KEY,
  legacyMigratedProps,
  markWelcomeShown,
  migrateLegacyStorage,
  readWelcome,
  recordLegacyResult,
  sendLegacyMigrated,
  takeLegacyReload,
  welcomeToShow,
  type StorageLike,
} from "./migrate";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function memory(initial: Record<string, string> = {}): StorageLike & { map: Map<string, string> } {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
  };
}
const blocked: StorageLike = {
  getItem: () => {
    throw new Error("SecurityError");
  },
  setItem: () => {
    throw new Error("SecurityError");
  },
  removeItem: () => {
    throw new Error("SecurityError");
  },
};
const LEGACY_VALUES = Object.fromEntries(LEGACY_STORAGE_KEYS.map((k) => [k, k === "games_completed" ? "7" : '{"state":{}}']));

describe("the legacy key lists", () => {
  it("the plan's five keys, split into removed and still read", () => {
    assert.deepEqual([...LEGACY_STORAGE_KEYS], ["chess-user-store", "chess-data-store", "games_completed", "twitter_share_prompted", "twitter_share_snoozed_at"]);
    for (const k of LEGACY_STORAGE_KEYS) assert.ok(LEGACY_KEYS_REMOVED.includes(k) !== Object.hasOwn(LEGACY_KEYS_STILL_READ, k), k);
    assert.deepEqual([...LEGACY_KEYS_REMOVED], ["chess-data-store"]);
  });

  // The source scan: a key may be removed only when no surface reads it; a kept key must still have a reader.
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(path.join(WEB, dir), { withFileTypes: true })) {
      const rel = path.posix.join(dir, e.name);
      if (e.isDirectory()) {
        if (!["node_modules", "generated"].includes(e.name) && !e.name.startsWith(".")) walk(rel);
      } else if (/\.(ts|tsx)$/.test(e.name) && !/\.(test|spec)\.tsx?$/.test(e.name)) files.push(rel);
    }
  };
  for (const d of ["app", "components", "features", "lib"]) walk(d);
  const mentions = (key: string) =>
    files.filter((f) => f !== "lib/storage/migrate.ts" && new RegExp(`["'\`]${key.replace(/[-]/g, "\\-")}["'\`]`).test(readFileSync(path.join(WEB, f), "utf8")));

  it("no source of this build reads a removed key (useDataStore only deletes its own old key)", () => {
    for (const key of LEGACY_KEYS_REMOVED) {
      const readers = mentions(key).filter((f) => f !== "lib/stores/useDataStore.ts");
      assert.deepEqual(readers, [], `${key} is still read: keep it (LEGACY_KEYS_STILL_READ)`);
    }
    const dataStore = readFileSync(path.join(WEB, "lib/stores/useDataStore.ts"), "utf8");
    assert.match(dataStore, /removeItem\(LEGACY_STORAGE_KEY\)/);
    assert.doesNotMatch(dataStore, /getItem\(LEGACY_STORAGE_KEY|name:\s*LEGACY_STORAGE_KEY/);
  });

  it("every kept key still has a reader (else it belongs in the removed list)", () => {
    for (const key of Object.keys(LEGACY_KEYS_STILL_READ)) assert.ok(mentions(key).length > 0, `${key}: no reader left, remove it`);
  });

  it("the event's key-count bound covers the list", () => {
    const max = launchClientEvents.system_legacy_migrated.shape.legacy_keys_deleted_count.maxValue;
    assert.equal(max, LEGACY_STORAGE_KEYS.length);
  });
});

describe("migrateLegacyStorage", () => {
  it("removes only the removed keys, once per device", () => {
    const s = memory({ ...LEGACY_VALUES, "rc-board": "x", theme: "dark" });
    assert.equal(migrateLegacyStorage(s), 1);
    assert.equal(s.getItem("chess-data-store"), null);
    for (const k of Object.keys(LEGACY_KEYS_STILL_READ)) assert.notEqual(s.getItem(k), null, `${k} kept`);
    assert.equal(s.getItem("rc-board"), "x");
    assert.equal(s.getItem("theme"), "dark");
    assert.equal(s.getItem(MIGRATED_KEY), "1");
    s.setItem("chess-data-store", "again");
    assert.equal(migrateLegacyStorage(s), 0, "guarded by rc:migrated:v1");
    assert.equal(s.getItem("chess-data-store"), "again");
  });

  it("a clean device: nothing removed, guard set", () => {
    const s = memory();
    assert.equal(migrateLegacyStorage(s), 0);
    assert.equal(s.getItem(MIGRATED_KEY), "1");
  });

  it("no storage or blocked storage: nothing, no throw", () => {
    assert.equal(migrateLegacyStorage(null), 0);
    assert.equal(migrateLegacyStorage(blocked), 0);
  });
});

describe("the welcome marker", () => {
  it("nothing removed on a new device: no marker, no toast, no event", () => {
    const s = memory();
    assert.equal(recordLegacyResult(s, { sw: false, caches: 0, keys: 0 }), null);
    assert.equal(s.getItem(WELCOME_KEY), null);
    assert.equal(welcomeToShow(s, "/home"), null);
    assert.equal(sendLegacyMigrated(s, () => assert.fail("sent"), () => true), false);
  });

  it("a legacy browser: the toast once, never on a board page, the event once after consent", () => {
    const s = memory();
    recordLegacyResult(s, { sw: true, caches: 18, keys: 0 });
    recordLegacyResult(s, { sw: false, caches: 0, keys: 1 });
    assert.deepEqual(readWelcome(s), { hadLegacySw: true, caches: 18, keys: 1, toast: "pending", sent: false });
    assert.equal(welcomeToShow(s, "/game/cmx8e5i3d84iqg6rsuiyirynp"), null, "not on the game");
    assert.equal(welcomeToShow(s, "/review/abc"), null, "not on a review");
    assert.ok(welcomeToShow(s, "/home"));
    markWelcomeShown(s);
    assert.equal(welcomeToShow(s, "/home"), null, "once per device");

    const sent: unknown[] = [];
    assert.equal(sendLegacyMigrated(s, (p) => sent.push(p), () => false), false, "no consent yet: kept for later");
    assert.equal(sendLegacyMigrated(s, (p) => sent.push(p), () => true), true);
    assert.equal(sendLegacyMigrated(s, (p) => sent.push(p), () => true), false, "once per device");
    assert.deepEqual(sent, [{ had_legacy_sw: true, legacy_caches_deleted_count: 18, legacy_keys_deleted_count: 1 }]);
    assert.equal(launchClientEvents.system_legacy_migrated.safeParse(sent[0]).success, true);

    recordLegacyResult(s, { sw: false, caches: 0, keys: 1 });
    assert.equal(welcomeToShow(s, "/home"), null, "a later clean-up never reopens the toast");
    assert.equal(readWelcome(s)!.sent, true);
  });

  it("counts stay inside the event's bounds; a bad marker reads as none", () => {
    const s = memory();
    for (let i = 0; i < 3; i++) recordLegacyResult(s, { sw: true, caches: 18, keys: 5 });
    const w = readWelcome(s)!;
    assert.equal(launchClientEvents.system_legacy_migrated.safeParse(legacyMigratedProps(w)).success, true);
    s.setItem(WELCOME_KEY, "{not json");
    assert.equal(readWelcome(s), null);
    s.setItem(WELCOME_KEY, JSON.stringify({ toast: "pending" }));
    assert.equal(readWelcome(s), null);
    assert.equal(readWelcome(blocked), null);
  });
});

describe("takeLegacyReload", () => {
  it("once per tab, never on a board page, never without session storage", () => {
    const s = memory();
    assert.equal(takeLegacyReload(s, "/game/g1"), false);
    assert.equal(takeLegacyReload(s, "/train/bank/session"), false);
    assert.equal(s.getItem(RELOADED_KEY), null, "a board page does not use up the reload");
    assert.equal(takeLegacyReload(s, "/about"), true);
    assert.equal(takeLegacyReload(s, "/about"), false);
    assert.equal(takeLegacyReload(null, "/about"), false);
    assert.equal(takeLegacyReload(blocked, "/about"), false);
  });
});

describe("legacy keys retired with the production rollout (verify-1 plan-completeness F11)", () => {
  it("dev, test and a switch-off build remove the unread key only; production early/full also removes the retired ones", async () => {
    const { legacyKeysToRemove, LEGACY_KEYS_RETIRED_BY, LEGACY_KEYS_STILL_READ } = await import("./migrate");
    const { productionRolloutOf } = await import("@/lib/flags/registry/p13");
    assert.deepEqual(legacyKeysToRemove(new Set()), ["chess-data-store"]);
    const prod = productionRolloutOf({ NEXT_PUBLIC_APP_ENV: "production", NEXT_PUBLIC_LAUNCH_EDGE: "on", RC_LAUNCH_VARIANT: "early" });
    assert.deepEqual([...legacyKeysToRemove(prod)].sort(), ["chess-data-store", "games_completed", "twitter_share_prompted", "twitter_share_snoozed_at"]);
    assert.ok(!legacyKeysToRemove(prod).includes("chess-user-store"), "a live reader keeps it");
    assert.deepEqual(legacyKeysToRemove(productionRolloutOf({ NEXT_PUBLIC_APP_ENV: "test", NEXT_PUBLIC_LAUNCH_EDGE: "on" })), ["chess-data-store"]);
    for (const k of Object.keys(LEGACY_KEYS_RETIRED_BY)) assert.ok(k in LEGACY_KEYS_STILL_READ, k);
  });
});
