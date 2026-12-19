// P12 persona states (phase-12 plan 6.9, 12 "Users"; interface check D-C). Pure checks of the registry and of the
// target guard; the writer itself runs on a real Postgres in packages/db/test/m12.int.test.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { P04_PERSONA_STATES } from "./p04-persona-states";
import { P05_PERSONA_STATES } from "./p05-persona-states";
import { P09_PERSONA_NAMES } from "./p09-persona-states";
import { P10_PERSONA_NAMES } from "./p10-persona-states";
import {
  P12_ADMIN_POOL,
  P12_FORBIDDEN_POOL,
  P12_PERSONA_NAMES,
  P12_PERSONA_STATES,
  getP12PersonaState,
  isP12PersonaName,
  p12TargetRefusal,
} from "./p12-persona-states";

const here = path.dirname(fileURLToPath(import.meta.url));
const admin = P12_PERSONA_STATES["p12-admin"];
const lapsed = P12_PERSONA_STATES["p12-lapsed"];

describe("P12 persona states", () => {
  it("registers the admin persona of D-C and the lapsed reader of D12-9", () => {
    assert.deepEqual([...P12_PERSONA_NAMES], ["p12-admin", "p12-lapsed"]);
    assert.deepEqual(Object.keys(P12_PERSONA_STATES).sort(), [...P12_PERSONA_NAMES].sort());
    for (const name of P12_PERSONA_NAMES) {
      const s = P12_PERSONA_STATES[name];
      assert.equal(s.name, name);
      assert.ok(s.description.length > 20, name);
      assert.ok(s.states.length > 0, name);
    }
    assert.deepEqual({ role: admin.role, billing: admin.billing }, { role: "ADMIN", billing: "member" });
    assert.deepEqual({ role: lapsed.role, billing: lapsed.billing }, { role: "USER", billing: "lapsed" });
    assert.equal(Object.values(P12_PERSONA_STATES).filter((s) => s.role === "ADMIN").length, 1, "one admin persona");
  });

  it("every design state it names is a state of a P12 board in docs/qa/design-states.json", () => {
    const doc = JSON.parse(readFileSync(path.join(here, "../../../docs/qa/design-states.json"), "utf8")) as {
      boards: { board: string; phase: number; props?: { state?: string[] } }[];
    };
    const known = new Set(doc.boards.flatMap((b) => (b.props?.state ?? []).map((s) => `${b.board}.${s}`)));
    for (const s of Object.values(P12_PERSONA_STATES).flatMap((p) => p.states)) assert.ok(known.has(s), s);
  });

  it("names never clash with earlier phases' personas; lookups refuse unknown names", () => {
    const earlier = new Set<string>([
      ...Object.keys(P04_PERSONA_STATES),
      ...Object.keys(P05_PERSONA_STATES),
      ...P09_PERSONA_NAMES,
      ...P10_PERSONA_NAMES,
      "member",
      "lapsed",
      "none",
      "trial5",
      "admin",
    ]);
    for (const name of P12_PERSONA_NAMES) assert.equal(earlier.has(name), false, name);
    assert.equal(isP12PersonaName("p12-admin"), true);
    assert.equal(isP12PersonaName("admin"), false);
    assert.throws(() => getP12PersonaState("p12-root"), /unknown P12 persona/);
  });
});

describe("p12TargetRefusal (no real account becomes an admin outside the local database)", () => {
  it("allows the admin role on pool users 01-04 of a loopback Postgres only", () => {
    for (let slot = P12_ADMIN_POOL.from; slot <= P12_ADMIN_POOL.to; slot++) {
      for (const host of ["127.0.0.1", "localhost", "::1", "LOCALHOST"]) assert.equal(p12TargetRefusal(admin, slot, host), null, `${slot}@${host}`);
    }
    assert.match(p12TargetRefusal(admin, 5, "127.0.0.1") ?? "", /pool users 1-4 only/);
    assert.match(p12TargetRefusal(admin, 0, "127.0.0.1") ?? "", /pool users 1-4 only/);
    assert.match(p12TargetRefusal(admin, "S", "127.0.0.1") ?? "", /pool users 1-4 only/);
    assert.match(p12TargetRefusal(admin, 2.5, "127.0.0.1") ?? "", /pool users 1-4 only/);
  });

  it("refuses the admin role on any non-loopback host (the Neon dev endpoint, a CI service name, a LAN address)", () => {
    for (const host of ["ep-cool-dew-123456.us-east-1.aws.neon.tech", "postgres", "10.0.0.5", "db.example.com", ""]) {
      assert.match(p12TargetRefusal(admin, 1, host) ?? "", /local Postgres only/, host);
    }
  });

  it("refuses pool users 17-24 (the staging seed) for every P12 persona; the lapsed reader runs anywhere else", () => {
    for (let slot = P12_FORBIDDEN_POOL.from; slot <= P12_FORBIDDEN_POOL.to; slot++) {
      assert.match(p12TargetRefusal(admin, slot, "127.0.0.1") ?? "", /staging seed/);
      assert.match(p12TargetRefusal(lapsed, slot, "127.0.0.1") ?? "", /staging seed/);
    }
    assert.equal(p12TargetRefusal(lapsed, 9, "ep-x.neon.tech"), null);
    assert.equal(p12TargetRefusal(lapsed, "S", "127.0.0.1"), null);
  });
});
