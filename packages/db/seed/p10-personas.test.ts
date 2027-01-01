// Phase 10 persona states and the writer's pure planning (phase-10 plan 6.10; build plan WP0-SCHEMA). The writes
// themselves run against a real Postgres and the running worker in
// apps/analysis-worker/src/jobs/account/p10-personas.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { P04_PERSONA_STATES } from "./p04-persona-states";
import { P05_PERSONA_STATES } from "./p05-persona-states";
import { P06_PERSONA_STATES, personaSourceGames } from "./p06-persona-states";
import { P09_PERSONA_STATES } from "./p09-persona-states";
import {
  getP10PersonaState,
  isForbiddenPoolSlot,
  isP10PersonaName,
  p10PartnerSlot,
  p10Username,
  P10_PERSONA_NAMES,
  P10_PERSONA_STATES,
} from "./p10-persona-states";
import { planOnlineGames, resultCounts } from "./p10-personas";

const NOW = new Date("2026-12-02T10:15:42.000Z");

describe("P10 persona states (phase-10 plan 6.10)", () => {
  it("registers the plan's twelve reset modes and QA's two profile modes, each under its own name", () => {
    assert.deepEqual([...P10_PERSONA_NAMES], [
      "p10-profile",
      "p10-rival",
      "p10-username",
      "p10-export",
      "p10-notify",
      "p10-trial",
      "p10-paid-monthly",
      "p10-pastdue",
      "p10-paused",
      "p10-switching",
      "p10-training",
      "p10-delete",
      "p10-newcomer",
      "p10-unlinked",
    ]);
    assert.deepEqual(Object.keys(P10_PERSONA_STATES).sort(), [...P10_PERSONA_NAMES].sort());
    for (const name of P10_PERSONA_NAMES) {
      const s = P10_PERSONA_STATES[name];
      assert.equal(s.name, name);
      assert.ok(s.description.length > 20, name);
      assert.ok(s.states.length > 0, name);
    }
  });

  it("never clashes with an earlier phase's persona name; lookups refuse unknown names", () => {
    for (const name of P10_PERSONA_NAMES) {
      for (const other of [P04_PERSONA_STATES, P05_PERSONA_STATES, P06_PERSONA_STATES, P09_PERSONA_STATES]) {
        assert.equal(name in other, false, name);
      }
    }
    assert.equal(isP10PersonaName("p10-rival"), true);
    assert.equal(isP10PersonaName("member"), false);
    assert.throws(() => getP10PersonaState("p10-nobody"), /unknown P10 persona/);
  });

  it("the billing and M10 columns each mode names (plan 6.10)", () => {
    const s = P10_PERSONA_STATES;
    assert.equal(s["p10-trial"].billing, "trial5");
    assert.equal(s["p10-pastdue"].billing, "payment_banner");
    assert.equal(s["p10-pastdue"].paymentFailed, true);
    assert.equal(s["p10-paused"].pause, true);
    assert.equal(s["p10-switching"].billing, "switching");
    assert.equal(s["p10-switching"].scheduledSwitch, true);
    assert.equal(s["p10-notify"].timeZone, "Asia/Kolkata");
    assert.deepEqual(
      P10_PERSONA_NAMES.filter((n) => s[n].pause || s[n].scheduledSwitch || s[n].paymentFailed),
      ["p10-pastdue", "p10-paused", "p10-switching"],
    );
    // The game-holding modes and the two exact profile modes clear the member's games; only online games need the worker.
    assert.deepEqual(P10_PERSONA_NAMES.filter((n) => s[n].clearGames), ["p10-profile", "p10-rival", "p10-export", "p10-delete", "p10-newcomer", "p10-unlinked"]);
    // regression: p10-export-no-games (games.pgn was empty on a fresh database).
    assert.equal(s["p10-export"].legendGames, true);
    assert.deepEqual(P10_PERSONA_NAMES.filter((n) => s[n].online !== null && s[n].online!.analyse > 0), ["p10-profile", "p10-rival", "p10-delete"]);
    // new_user: no game at all; not_linked: games (the 2 legend games) but no link; neither keeps a stale link.
    assert.deepEqual(P10_PERSONA_NAMES.filter((n) => s[n].noLinkedAccount), ["p10-newcomer", "p10-unlinked"]);
    assert.equal(s["p10-newcomer"].online === null && !s["p10-newcomer"].legendGames && s["p10-newcomer"].importedGames === 0, true);
    assert.equal(s["p10-unlinked"].legendGames && s["p10-unlinked"].importedGames === 0 && !s["p10-unlinked"].linkedAccount, true);
    assert.deepEqual(P10_PERSONA_NAMES.filter((n) => s[n].online?.against === "partner"), ["p10-rival", "p10-delete"]);
    assert.equal(s["p10-delete"].reports && s["p10-delete"].linkedAccount, true);
  });

  it("p10-profile holds 12 games: 7 online (2 graded), 2 legend, 3 imported, plus milestones", () => {
    const p = P10_PERSONA_STATES["p10-profile"];
    const online = p.online!.picks.reduce((n, x) => n + x.count, 0);
    assert.equal(online + (p.legendGames ? 2 : 0) + p.importedGames, 12);
    assert.equal(p.online!.analyse, 2);
    assert.equal(p.importedGames, 3);
    assert.equal(p.milestones, true);
  });

  it("usernames follow §8.6 and are unique per slot and persona", () => {
    assert.equal(p10Username("p10a", 3), "p10a_03");
    assert.equal(p10Username("p10r", 12), "p10r_12");
    assert.equal(p10Username("p10a", "S"), "p10a_s");
    const names = new Set<string>();
    for (const n of P10_PERSONA_NAMES) {
      const prefix = P10_PERSONA_STATES[n].usernamePrefix;
      assert.ok(prefix, n);
      for (const slot of [1, 2, 16, "S"] as const) {
        const u = p10Username(prefix, slot);
        assert.match(u, /^[a-z0-9][a-z0-9_]{2,19}$/);
        assert.equal(names.has(u), false, u);
        names.add(u);
      }
    }
  });

  it("slot partners pair the two slots of one Playwright worker; pool users 17-24 are forbidden", () => {
    assert.deepEqual([1, 2, 3, 4, 15, 16].map(p10PartnerSlot), [2, 1, 4, 3, 16, 15]);
    assert.throws(() => p10PartnerSlot(0), /no slot partner/);
    assert.deepEqual([16, 17, 20, 24, 25].map(isForbiddenPoolSlot), [false, true, true, true, false]);
  });
});

describe("P10 online game plan (real CC0 games of the P6 extract)", () => {
  it("p10-rival: 6 games, the rival wins 3, draws 1 and loses 2, newest at the reset's minute, every 26 h before", () => {
    const s = P10_PERSONA_STATES["p10-rival"];
    const g = planOnlineGames(s.name, s.online!.picks, s.online!.analyse, NOW);
    assert.equal(g.length, 6);
    assert.deepEqual(resultCounts(g), { win: 3, draw: 1, loss: 2 });
    assert.equal(g[0]!.endedAt.toISOString(), "2026-12-02T10:15:00.000Z");
    assert.equal(g[1]!.endedAt.getTime(), g[0]!.endedAt.getTime() - 26 * 3_600_000);
    assert.deepEqual(g.map((x) => x.analyse), [true, true, false, false, false, false]);
    assert.equal(new Set(g.map((x) => x.source.k)).size, 6, "a source game is picked once");
    assert.ok(g.every((x) => x.key.startsWith("p10:p10-rival:")));
  });

  it("p10-profile mixes blitz and rapid; the plan is deterministic within a minute", () => {
    const s = P10_PERSONA_STATES["p10-profile"];
    const a = planOnlineGames(s.name, s.online!.picks, s.online!.analyse, NOW);
    const b = planOnlineGames(s.name, s.online!.picks, s.online!.analyse, new Date(NOW.getTime() + 15_000));
    assert.deepEqual(a, b);
    assert.deepEqual(a.map((x) => x.source.tc.split("+")[0]), ["180", "180", "180", "180", "180", "600", "600"]);
  });

  it("refuses a pick the extract cannot satisfy", () => {
    const games = personaSourceGames();
    const draws = games["1500:BLITZ"].filter((x) => x.res === "1/2-1/2").length;
    assert.throws(
      () => planOnlineGames("p10-rival", [{ cell: "1500:BLITZ", count: draws + 1, result: "draw" }], 0, NOW),
      /the extract has \d+ 1500:BLITZ games the member draws/,
    );
  });
});
