// The P7 personas as the web registers them (phase-07 plan 6.6; e2e/personas/p07.ts): the six names are in the persona
// tool's registry without clashing with an earlier phase's; their billing columns land in the states the viewer derives
// (a paid member equal to P1's `member`, or a running trial of TRIAL_DAYS); every reset clears the user's games first
// (the P7 writer writes G-01 itself). The rows a reset writes are checked on Postgres in p07-personas.int.test.ts and
// packages/db/test/p07-personas.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { P07_PERSONA_NAMES, P07_TRIAL_DAYS } from "@repo/db/seed/p07-persona-states";
import { isEntitled } from "../../lib/billing/entitlement-rules";
import { isInTrial, TRIAL_DAYS, trialDaysLeft } from "../../lib/billing/trial-rules";
import { P01_PERSONAS } from "../../e2e/personas/p01";
import { P03_PERSONAS, isP03Persona } from "../../e2e/personas/p03";
import { P04_PERSONAS } from "../../e2e/personas/p04";
import { P05_PERSONAS } from "../../e2e/personas/p05";
import { P07_PERSONAS, isP07Persona } from "../../e2e/personas/p07";
import { PERSONAS, getPersona, personaRow, resetPersona } from "./personas";

const NOW = new Date("2026-11-12T19:00:00.000Z");
const EMAIL = "e2e-pool05+clerk_test@chessbattle.dev";

describe("P7 personas in the persona tool", () => {
  it("all six are registered, phase 7, with no name taken from an earlier phase", () => {
    assert.deepEqual(Object.keys(P07_PERSONAS), [...P07_PERSONA_NAMES]);
    const earlier = new Set([...Object.keys(P01_PERSONAS), ...Object.keys(P03_PERSONAS), ...Object.keys(P04_PERSONAS), ...Object.keys(P05_PERSONAS)]);
    for (const name of P07_PERSONA_NAMES) {
      assert.ok(!earlier.has(name), `${name} clashes`);
      const p = getPersona(name);
      assert.equal(PERSONAS[name], p);
      assert.equal(p.phase, 7);
      assert.ok(isP07Persona(p) && p.p07 === name);
      assert.ok(isP03Persona(p), "P3 clears the user's games on every P7 reset");
      assert.deepEqual(p.games, { clear: true, fixtures: [] });
      assert.ok(p.state?.startsWith("V3Coach"), name);
    }
    assert.equal(isP07Persona(P01_PERSONAS.member), false);
  });

  it("the trial length is the billing rules' TRIAL_DAYS", () => {
    assert.equal(P07_TRIAL_DAYS, TRIAL_DAYS);
  });

  it("members get exactly P1's member columns; trialists are entitled and inside the trial", () => {
    const member = personaRow(EMAIL, P01_PERSONAS.member, NOW);
    for (const name of ["coach-member", "coach-fresh", "coach-capped", "coach-month-capped"] as const) {
      const r = personaRow(EMAIL, getPersona(name), NOW);
      assert.deepEqual(r, member, name);
      assert.equal(isEntitled(r, NOW), true);
      assert.equal(isInTrial(r, NOW), false);
    }
    const capped = personaRow(EMAIL, getPersona("coach-trial-capped"), NOW);
    assert.ok(isEntitled(capped, NOW) && isInTrial(capped, NOW));
    assert.equal(NOW.getTime() - capped.trialStartedAt!.getTime(), 2 * 86_400_000, "trialStartedAt 2 days ago (plan 6.6)");
    assert.equal(trialDaysLeft(capped.trialEndsAt, NOW), 5);
    const lapsing = personaRow(EMAIL, getPersona("coach-lapsing"), NOW);
    assert.ok(isEntitled(lapsing, NOW) && isInTrial(lapsing, NOW), "coach-lapsing is an active trial until set-membership flips it");
    assert.equal(lapsing.subscriptionId, `e2e_persona_${EMAIL}`);
  });

  it("--dry-run resolves the target and the persona without writing", async () => {
    const lines: string[] = [];
    const r = await resetPersona("E2E_POOL_05", "coach-capped", { dryRun: true, now: NOW, databaseUrl: "postgresql://u:p@localhost:5433/db", log: (l) => lines.push(l) });
    assert.equal(r.applied, false);
    assert.equal(r.persona, "coach-capped");
    assert.ok(lines.some((l) => l.includes("coach-capped")));
  });
});
