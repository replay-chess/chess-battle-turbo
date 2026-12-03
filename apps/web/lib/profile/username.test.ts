// Usernames (phase-10 plan §8.6, §12.1): the static rules, availability order, suggestions and the generator.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { USERNAME_KEY_RE } from "@repo/contracts/http/profile.rules";
import { BLOCKED_WORDS, containsBlockedWord } from "./blocked-words";
import { RESERVED_PREFIXES, RESERVED_USERNAMES, isReservedKey } from "./reserved";
import {
  codeSuffix,
  decideAvailability,
  generateUsername,
  isValidUsernameKey,
  slugForUsername,
  staticUsernameProblem,
  usernameCandidates,
  usernameSuggestions,
  type AvailabilityFacts,
} from "./username";

const NOW = new Date("2026-12-02T10:00:00Z");
const DAY = 86_400_000;

describe("reserved and blocked words", () => {
  it("reserves the plan's keys exactly and by prefix, case-insensitively", () => {
    for (const k of ["admin", "settings", "me", "u", "p", "deleted", "replay_chess", "official", "sign_up"]) {
      assert.ok(isReservedKey(k), k);
    }
    assert.ok(isReservedKey("Admin"));
    assert.ok(isReservedKey("admin_rohit") && isReservedKey("replaychess_team") && isReservedKey("support_bot"));
    assert.equal(isReservedKey("administrator2"), false, "only the listed prefixes");
    assert.equal(isReservedKey("knightowl_88"), false);
    assert.equal(RESERVED_USERNAMES.size, 45);
    assert.deepEqual(RESERVED_PREFIXES, ["admin_", "replaychess_", "support_"]);
  });

  it("blocks profanity as a substring of the key, without the common false positives", () => {
    assert.ok(containsBlockedWord("xfuckx") && containsBlockedWord("Shit_happens"));
    for (const ok of ["classic_ross", "documents", "dickens_fan", "peacock", "grapefruit", "scrape_42", "bass_player"]) {
      assert.equal(containsBlockedWord(ok), false, ok);
    }
    for (const w of BLOCKED_WORDS) assert.equal(w, w.toLowerCase());
  });
});

describe("static rules (regex → reserved)", () => {
  it("follows the plan's regex: 3–20 chars, starts with a letter or digit, letters/digits/underscore", () => {
    assert.equal(staticUsernameProblem("knightowl_88"), null);
    assert.equal(staticUsernameProblem("KnightOwl_88"), null, "stored as typed");
    assert.equal(staticUsernameProblem("9lives"), null);
    for (const bad of ["ab", "_abc", "a".repeat(21), "with space", "dash-ed", "émile", ""]) {
      assert.equal(staticUsernameProblem(bad), "invalid", bad);
    }
    assert.equal(staticUsernameProblem("a".repeat(20)), null);
    assert.equal(staticUsernameProblem("Settings"), "reserved");
    assert.equal(staticUsernameProblem("fuckface"), "reserved", "a blocked word reads as reserved");
  });
});

describe("availability (§8.6 order)", () => {
  const f = (over: Partial<AvailabilityFacts>): AvailabilityFacts => ({
    username: "knightowl_88",
    takenByOther: false,
    historyOfOtherAt: null,
    callerChangedAt: null,
    callerKey: "rohit_ab12",
    now: NOW,
    ...over,
  });

  it("invalid → reserved → taken → cooldown", () => {
    assert.deepEqual(decideAvailability(f({ username: "x" })), { available: false, key: "x", reason: "invalid" });
    assert.deepEqual(decideAvailability(f({ username: "admin", takenByOther: true })), { available: false, key: "admin", reason: "reserved" });
    assert.deepEqual(decideAvailability(f({ takenByOther: true, callerChangedAt: NOW })), { available: false, key: "knightowl_88", reason: "taken" });
    const changed = new Date(NOW.getTime() - 10 * DAY);
    assert.deepEqual(decideAvailability(f({ callerChangedAt: changed })), {
      available: false,
      key: "knightowl_88",
      reason: "cooldown",
      nextChangeAt: new Date(changed.getTime() + 30 * DAY),
    });
    assert.deepEqual(decideAvailability(f({})), { available: true, key: "knightowl_88" });
  });

  it("another user's old handle is held for 90 days, then free", () => {
    assert.equal(decideAvailability(f({ historyOfOtherAt: new Date(NOW.getTime() - 89 * DAY) })).available, false);
    assert.equal(decideAvailability(f({ historyOfOtherAt: new Date(NOW.getTime() - 91 * DAY) })).available, true);
  });

  it("re-casing your own handle is not `taken`; the first change has no cooldown; 30 days later it is allowed", () => {
    assert.equal(decideAvailability(f({ username: "Rohit_AB12", takenByOther: true })).available, true);
    assert.equal(decideAvailability(f({ callerChangedAt: null })).available, true);
    assert.equal(decideAvailability(f({ callerChangedAt: new Date(NOW.getTime() - 30 * DAY) })).available, true);
  });
});

describe("suggestions", () => {
  it("{u}_2 … {u}_9, then {u}{yy}, all fitted to 20 characters and valid", () => {
    assert.deepEqual(usernameSuggestions("knightowl", NOW), [
      "knightowl_2", "knightowl_3", "knightowl_4", "knightowl_5", "knightowl_6", "knightowl_7", "knightowl_8", "knightowl_9", "knightowl26",
    ]);
    const long = "a".repeat(20);
    for (const s of usernameSuggestions(long, NOW)) {
      assert.ok(s.length <= 20, s);
      assert.equal(staticUsernameProblem(s), null, s);
    }
  });
});

describe("generator", () => {
  it("slug: NFKD, marks stripped, runs of other characters → _, ≤ 14, padded with `player`", () => {
    assert.equal(slugForUsername("Rohit Pandit"), "rohit_pandit");
    assert.equal(slugForUsername("  Émile   Zöla-Brontë "), "emile_zola_bro");
    assert.equal(slugForUsername("Jo"), "jo_player");
    assert.equal(slugForUsername("李小龙"), "player");
    assert.equal(slugForUsername(""), "player");
    assert.equal(slugForUsername("Ana-María de la Fuente"), "ana_maria_de_l");
    assert.ok(slugForUsername("abcdefghijklm_xyz").length <= 14);
    assert.doesNotMatch(slugForUsername("abcdefghijklm_xyz"), /_$/);
  });

  it("code suffix: four base32 characters, stable per code", () => {
    assert.equal(codeSuffix("AB7C2X"), "ab7c");
    assert.match(codeSuffix("018901"), /^[a-z2-7]{4}$/, "digits outside base32 fall back to a hash");
    assert.equal(codeSuffix("018901"), codeSuffix("018901"));
    assert.notEqual(codeSuffix("018901"), codeSuffix("018902"));
  });

  it("candidates: valid handles first (display casing), then slug_xxxx and its _2 … _9", () => {
    const c = usernameCandidates({ handles: ["MagnusFan_99", "bad handle!", "admin"], name: "Rohit Pandit", code: "AB7C2X" });
    assert.equal(c[0], "MagnusFan_99");
    assert.equal(c[1], "rohit_pandit_ab7c");
    assert.equal(c[2], "rohit_pandit_ab7c_2".slice(0, 20));
    assert.equal(c.length, 10);
    for (const x of c) assert.equal(staticUsernameProblem(x), null, x);
  });

  it("never generates a reserved or blocked handle from the name", () => {
    const c = usernameCandidates({ handles: [], name: "Admin", code: "ZZZZZZ" });
    assert.equal(c[0], "player_zzzz");
    assert.equal(usernameCandidates({ handles: [], name: "Shit Head", code: "QQQQQQ" })[0], "player_qqqq");
  });

  it("returns the first free candidate, and widens past collisions", async () => {
    const taken = new Set(["magnusfan_99", "rohit_pandit_ab7c"]);
    assert.equal(await generateUsername({ handles: ["MagnusFan_99"], name: "Rohit Pandit", code: "AB7C2X" }, (k) => !taken.has(k)), "rohit_pandit_ab7c_2");
    const all = await generateUsername({ handles: [], name: "Rohit Pandit", code: "AB7C2X" }, (k) => !k.startsWith("rohit_pandit_ab7c"));
    assert.match(all, /^rohit_pand_[a-z2-7]{8}$/);
    assert.ok(isValidUsernameKey(all.toLowerCase()));
    await assert.rejects(generateUsername({ handles: [], name: "x", code: "y" }, () => false, 12), /no free username/);
  });

  it("every generated key matches the B8 verification regex", async () => {
    const names = ["Rohit Pandit", "", "Jo", "Ünïcödé Ñame With Many Words", "12345678901234567890", "李小龙", "a_b", "O'Brien"];
    for (const name of names) {
      const u = await generateUsername({ handles: [], name, code: "CODE42" }, () => true);
      assert.match(u.toLowerCase(), USERNAME_KEY_RE, name);
    }
  });
});
