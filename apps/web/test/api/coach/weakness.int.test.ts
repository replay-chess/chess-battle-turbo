/**
 * The coach reads the Phase 6 Weakness Profile (phase-07 plan §4.3, §8.2; the P6 swap of the P7 stage-A report §4) on
 * a real Postgres. Every profile is real data built the way the P6 route tests build theirs (../weakness-world.ts):
 * CC0 Lichess games and the oracle games graded and written as the worker writes them, B-W1's per-game inputs, the A6
 * bank, and snapshots computed by the real `computeWeakness()` over the rows read back from Postgres. Members:
 *   V  rating band, CC0 games + 3 more copies of its time-trouble games   READY, `vs_band` → "Your top weakness", band rates
 *   F  rating band, the same 62 CC0 games    READY, `most_frequent`  → "Your most common mistake", no band words
 *   P  17 analysed games                     INSUFFICIENT, no preliminary rows → nothing (the preliminary mapping: weakness.test.ts)
 *   Z  analysed games, no snapshot           none                    → no weakness facts, no study chip
 * and V again with the `weakness` flag off → nothing, although the READY snapshot is there.
 * What is checked: the general facts (`loadCoachWeakness` → `buildGeneralFacts`, exactly what CO-3/CO-4 `scope=general`
 * build), CO-8's chips and CO-1 general's board chips through the real route handlers, and that no position (no FEN,
 * no mistake ref of P6's examples) ever enters the facts. Skipped unless TEST_DATABASE_URL is set; throwaway databases.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { decodeErrorLogs } from "@repo/chess-analysis/codec";
import { buildGeneralFacts } from "@repo/chess-analysis/coach/facts";
import { CoachContext, CoachSuggestions } from "@repo/contracts/http/coach";
import { ok } from "@repo/contracts/http/envelope";
import { Prisma } from "@repo/db";
import { WeaknessPayload } from "@repo/contracts/http/weakness";
import type { RouteHandler } from "@/lib/api/route";
import type { GamesDb } from "@/lib/games/snapshot.server";
import { installTestDeps, jsonOf, noParams, request } from "../../helpers/route-harness";
import { weaknessWorld, WEAKNESS_ENV, WORLD_NOW, type Member } from "../weakness-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

const STUDY = "What should I study this week?";
const FEN_RE = /\b[rnbqkpRNBQKP1-8]{1,8}(?:\/[rnbqkpRNBQKP1-8]{1,8}){7}\b/;

describe("the coach reads the Weakness Profile (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = weaknessWorld(url ?? "");
  let V: Member;
  let F: Member;
  let P: Member;
  let Z: Member;
  const H: Record<string, { GET?: RouteHandler }> = {};

  /** The flags of one call: the coach on, the Weakness Profile on or off (FLAGS_OVERRIDE, as e2e). */
  const flags = (weakness: boolean) => {
    process.env.FLAGS_OVERRIDE = `train:on,weakness:${weakness ? "on" : "off"},coach:on`;
  };

  async function get(name: "suggestions" | "context", m: Member, query: Record<string, string>) {
    const t = installTestDeps({ userId: `user_${m.ref}`, viewer: w.viewerOf(m), env: { ROUTE_VALIDATE_RESPONSES: "1", ...WEAKNESS_ENV }, clock: WORLD_NOW.getTime() });
    try {
      const res = await H[name]!.GET!(request(`/api/coach/${name}?${new URLSearchParams(query).toString()}`), noParams({}));
      assert.equal(res.status, 200, `${name}: ${res.status}`);
      return { body: (await jsonOf(res)) as unknown, recorded: t.recorded };
    } finally {
      t.restore();
    }
  }
  const chips = async (m: Member) => ok(CoachSuggestions).parse((await get("suggestions", m, { scope: "general" })).body).data.suggestions.map((s) => s.label);
  const boardChips = async (m: Member) => {
    const c = ok(CoachContext).parse((await get("context", m, { scope: "general", ply: "0" })).body).data;
    assert.ok(c.plyView, "an analysed game gives the general board");
    return c.plyView.suggestions.map((s) => s.label);
  };
  /** TR-5's own payload for `m` (the profile page's rows). */
  const profile = async (m: Member) => {
    const r = await w.call("weakness", "GET", "/api/train/weakness", m, { now: WORLD_NOW });
    assert.equal(r.res.status, 200);
    return ok(WeaknessPayload).parse(await r.json()).data;
  };
  /** The general facts the ask pipeline builds for `m` (ask.server.ts `loadContext`: the same loader and builder). */
  const facts = async (m: Member) => {
    const { loadCoachWeakness } = await import("@/lib/coach/weakness.server");
    const t = installTestDeps({ userId: `user_${m.ref}`, viewer: w.viewerOf(m), env: { ...WEAKNESS_ENV }, clock: WORLD_NOW.getTime() });
    try {
      const weakness = await loadCoachWeakness(w.db as unknown as GamesDb, w.viewerOf(m), WORLD_NOW);
      return { weakness, facts: buildGeneralFacts({ recentGames: [], weakness, bank: null }) };
    } finally {
      t.restore();
    }
  };
  const noPositions = (json: string, p: WeaknessPayload) => {
    assert.doesNotMatch(json, FEN_RE, "no FEN in the weakness facts");
    for (const r of [...p.top, ...p.more]) if (r.example) assert.ok(!json.includes(r.example.mistakeRef), "no example mistake ref");
  };

  before(async () => {
    await w.setup();
    flags(true);
    for (const name of ["suggestions", "context"]) H[name] = (await import(`@/app/api/coach/${name}/route`)) as { GET?: RouteHandler };
    // V: the 62 real CC0 games plus three more copies of the ones where V blundered with under a minute left (P6's
    // "a real excess made of real games", eligibility.real.test.ts): V's time-pressure rate stands out against the
    // band, so the list is a band comparison. The copies are found from V's own graded inputs (Q-W5, ERROR_LOG_V1).
    V = await w.member("coach-vsband", { timeZone: "Asia/Kolkata", rating: 1350, ratingBand: "R1200_1600" });
    const vOpp = await w.member("coach-vsband-opp", { rating: 1410 });
    const vRefs = await w.playCc0(V, vOpp, { count: 62, spacingDays: 1 });
    assert.equal((await w.computeInputs([V])).failed, 0);
    const ids = await w.db.$queryRaw<{ id: bigint; ref: string }[]>(Prisma.sql`SELECT id, "referenceId" AS ref FROM games WHERE "referenceId" = ANY(${vRefs})`);
    const refOf = new Map(ids.map((r) => [String(r.id), r.ref]));
    const graded = (await w.inputs(V, WORLD_NOW)).map((r) => ({ slot: vRefs.indexOf(refOf.get(String(r.gameId)) ?? ""), errors: decodeErrorLogs(r.errorLog) }));
    const lowest = Math.max(...graded.flatMap((g) => g.errors.map((e) => e.clockBucket)));
    const timeTrouble = graded.filter((g) => g.slot >= 0 && g.errors.some((e) => e.clockBucket === lowest)).map((g) => g.slot);
    assert.ok(timeTrouble.length >= 10, `${timeTrouble.length} games with a blunder under a minute`);
    for (let copy = 1; copy <= 3; copy++) {
      await w.playCc0(V, vOpp, { count: timeTrouble.length, pick: timeTrouble, copy, newestDaysAgo: 1 + copy / 10, spacingDays: 1 });
    }
    F = await w.member("coach-frequent", { timeZone: "Europe/Berlin", rating: 1500, ratingBand: "R1200_1600" });
    const fOpp = await w.member("coach-frequent-opp", { rating: 1480 });
    await w.playCc0(F, fOpp, { count: 62 });
    P = await w.member("coach-prelim");
    const pOpp = await w.member("coach-prelim-opp");
    await w.playCc0(P, pOpp, { count: 17, spacingDays: 3 });
    Z = await w.member("coach-none");
    const zOpp = await w.member("coach-none-opp");
    await w.playCc0(Z, zOpp, { count: 6, timeClasses: ["BLITZ"], from: 20, spacingDays: 2 });
    const inputs = await w.computeInputs([V, F, P, Z]);
    assert.equal(inputs.failed, 0, inputs.failures.join("; "));
    await w.bank(V);
    await w.bank(F);
    const v = await w.recompute(V);
    const f = await w.recompute(F);
    assert.equal(v.draft.status, "READY");
    assert.equal(v.draft.metrics.listMode, "vs_band", "V's time trouble stands out against the band");
    assert.equal(f.draft.status, "READY");
    assert.equal(f.draft.metrics.listMode, "most_frequent", "F plays like the band: nothing stands out");
    const p = await w.recompute(P);
    assert.equal(p.draft.status, "INSUFFICIENT");
  });

  after(async () => {
    await w.teardown();
  });

  it("a READY band-ranked profile: the top three as TR-5 shows them, named the top weakness, with the band's rate; the study chip", async () => {
    flags(true);
    const p = await profile(V);
    const { weakness, facts: f } = await facts(V);
    assert.ok(weakness && f.weakness);
    assert.equal(f.weakness.naming, "Your top weakness");
    assert.equal(f.weakness.preliminary, false);
    assert.deepEqual(
      f.weakness.top.map((t) => t.theme),
      p.top.slice(0, 3).map((r) => r.label),
    );
    const top = p.top[0]!;
    assert.ok(top.band !== null, "a band comparison has band rates");
    assert.match(f.weakness.top[0]!.rateWords, /^\d+\.\d per 100 moves(?: under 1 min)?, players at your rating \d+\.\d$/);
    assert.ok(f.weakness.top.every((t) => t.gamesSeen !== null && t.ofGames !== null && t.gamesSeen <= t.ofGames));
    const planned = p.weekPlan.map((x) => `${x.kind}:${x.label}`);
    assert.ok(f.weakness.weekPlan.every((x) => planned.includes(`${x.kind}:${x.label}`)), "the week plan is TR-5's");
    noPositions(JSON.stringify(f.weakness), p);
    assert.ok((await chips(V)).includes(STUDY), "CO-8 offers the study chip");
    assert.ok((await boardChips(V)).includes(STUDY), "CO-1 general's board offers it too");
  });

  it("a READY most-frequent profile: named the most common mistake, never a weakness ranking, no band words", async () => {
    flags(true);
    const p = await profile(F);
    assert.equal(p.listMode, "most_frequent");
    const { facts: f } = await facts(F);
    assert.ok(f.weakness);
    assert.equal(f.weakness.naming, "Your most common mistake");
    const json = JSON.stringify(f.weakness);
    assert.doesNotMatch(json, /weakness/i, "nothing in the facts calls a most-frequent row a weakness");
    assert.doesNotMatch(json, /players at your rating/, "no comparison the profile does not make");
    assert.deepEqual(
      f.weakness.top.map((t) => t.theme),
      p.top.slice(0, 3).map((r) => r.label),
    );
    noPositions(json, p);
    assert.ok((await chips(F)).includes(STUDY));
  });

  it("an INSUFFICIENT profile with no preliminary rows: nothing to say about it, no study chip", async () => {
    flags(true);
    const p = await profile(P);
    assert.equal(p.status, "insufficient");
    assert.deepEqual(p.preliminary, []);
    const { weakness, facts: f } = await facts(P);
    assert.equal(weakness, null);
    assert.equal(f.weakness, undefined);
    assert.ok(!(await chips(P)).includes(STUDY));
  });

  it("no profile: the facts omit weakness and no study chip", async () => {
    flags(true);
    const { weakness, facts: f } = await facts(Z);
    assert.equal(weakness, null);
    assert.equal(f.weakness, undefined);
    assert.ok(!(await chips(Z)).includes(STUDY));
    assert.ok(!(await boardChips(Z)).includes(STUDY));
  });

  it("the `weakness` flag off: nothing about the profile, although V's READY snapshot is there; CO-8 stays one statement", async () => {
    flags(false);
    try {
      const { weakness, facts: f } = await facts(V);
      assert.equal(weakness, null);
      assert.equal(f.weakness, undefined);
      const r = await get("suggestions", V, { scope: "general" });
      assert.ok(!ok(CoachSuggestions).parse(r.body).data.suggestions.some((s) => s.label === STUDY));
      assert.equal(r.recorded.logs.find((l) => l.message === "api")!.context.dbStatements, 1, "no snapshot read with the flag off");
      assert.ok(!(await boardChips(V)).includes(STUDY));
    } finally {
      flags(true);
    }
    const on = await get("suggestions", V, { scope: "general" });
    assert.equal(on.recorded.logs.find((l) => l.message === "api")!.context.dbStatements, 2, "the plan's 2 queries with P6 on");
  });
});
