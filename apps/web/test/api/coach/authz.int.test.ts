/**
 * The §11.1 authorisation matrix of the P7-D1 coach routes on real rows (phase-07 plan §11.1, §12.3): the review seed's
 * G-01 game and a coach thread of its member (the owner), another member who did not play it (the stranger, who has a
 * game of their own), an admin who did not play it, a non-member and a lapsed member. Anonymous → 401 everywhere; a
 * non-member → 402 `trial_available` and a lapsed member → 402 `expired` on every member route, while CO-9 lets a
 * lapsed member stop their own stream (204) and answers a non-member 404; the stranger and the admin → 404 on the
 * owner's game, thread and messages (never 403), 200 on their own; the owner → 200 / 204. No response carries
 * `max-age`. CO-3 / CO-4 (the streams) are P7-D2's and covered by its tests.
 *
 * Skipped unless TEST_DATABASE_URL is set. Throwaway databases only.
 */
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { after, before, describe, it } from "node:test";
import { coachEndpoints } from "@repo/contracts/http/registry";
import { ErrorEnvelope } from "@repo/contracts/http/envelope";
import type { Viewer } from "@/lib/auth/viewer";
import { assertNoMaxAge, coachWorld, type Member, type RouteName } from "./coach-world";

const STUB = "data:text/javascript,export%20%7B%7D";
nodeModule.registerHooks({
  resolve: (specifier, context, next) => (specifier === "server-only" ? { url: STUB, shortCircuit: true } : next(specifier, context)),
});

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

const G01_36 = "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19";

type Case = { id: string; name: RouteName; method: "GET" | "POST"; path: string; params: Record<string, string>; query?: Record<string, string>; body?: unknown };

describe("P7-D1 coach authz matrix (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = coachWorld(url ?? "");
  let owner: Member;
  let stranger: Member;
  let gameRef: string;
  let strangerGameRef: string;
  let threadRef: string;
  let answerRef: string;
  let streamingRef: string;
  const cases: Case[] = [];

  before(async () => {
    await w.setup();
    owner = await w.member("authz-owner");
    stranger = await w.member("authz-stranger");
    gameRef = (await w.games(owner, ["GAME"])).GAME!;
    strangerGameRef = (await w.games(stranger, ["CLEAN"])).CLEAN!;
    const t = await w.thread(owner, { gameRef });
    threadRef = t.referenceId;
    answerRef = (await w.qa(owner, t.id, { question: "Why was 19.Qd2 a miss?", sentences: await w.verifiedG01(owner, gameRef) })).coach.ref;
    streamingRef = (await w.qa(owner, t.id, { question: "What’s the plan here?", sentences: [], status: "STREAMING" })).coach.ref;
    cases.push(
      { id: "coach.context", name: "context", method: "GET", path: "/api/coach/context", params: {}, query: { scope: "game", gameRef } },
      { id: "coach.threads.messages", name: "threadMessages", method: "GET", path: `/api/coach/threads/${threadRef}/messages`, params: { ref: threadRef } },
      { id: "coach.messages.get", name: "message", method: "GET", path: `/api/coach/messages/${answerRef}`, params: { ref: answerRef } },
      { id: "coach.hint", name: "hint", method: "POST", path: "/api/coach/hint", params: {}, body: { fen: G01_36, level: 2, bestUci: "f1f5", pv: [] } },
      { id: "coach.messages.feedback", name: "feedback", method: "POST", path: `/api/coach/messages/${answerRef}/feedback`, params: { ref: answerRef }, body: { rating: "up" } },
      { id: "coach.suggestions", name: "suggestions", method: "GET", path: "/api/coach/suggestions", params: {}, query: { scope: "general" } },
      { id: "coach.messages.stop", name: "stop", method: "POST", path: `/api/coach/messages/${streamingRef}/stop`, params: { ref: streamingRef } },
    );
  });
  after(async () => {
    await w.db.coachMessage.updateMany({ where: { referenceId: streamingRef }, data: { status: "ABORTED" } });
    await w.teardown();
  });

  const send = (c: Case, m: Member | null, init: { viewer?: Viewer; signedOut?: boolean } = {}) =>
    w.call(c.name, c.method, c.path, m, { params: c.params, ...(c.query ? { query: c.query } : {}), ...(c.body !== undefined ? { body: c.body } : {}), ...init });
  const expectCode = async (r: Awaited<ReturnType<typeof send>>, status: number, code: string, label: string) => {
    assert.equal(r.res.status, status, `${label}: ${await r.res.clone().text()}`);
    assertNoMaxAge(r.res, label);
    const err = ErrorEnvelope.parse(await r.json()).error;
    assert.equal(err.code, code, label);
    return err;
  };

  it("covers every D1 coach entry of the registry (CO-3 / CO-4 are P7-D2's streams)", () => {
    const d1 = Object.values(coachEndpoints).map((e) => e.id).filter((id) => id !== "coach.messages.create" && id !== "coach.messages.retry");
    assert.deepEqual(cases.map((c) => c.id).sort(), d1.sort());
  });

  it("anonymous → 401 on every route", async () => {
    for (const c of cases) await expectCode(await send(c, null, { signedOut: true }), 401, "unauthorized", `${c.id} anonymous`);
  });

  it("a signed-in non-member → 402 trial_available on member routes; CO-9 → 404 (not their message)", async () => {
    const viewer = w.viewerOf(stranger, { entitlement: { member: false, entitled: false, state: "none", trial: { used: false, eligible: true } } });
    for (const c of cases) {
      const r = await send(c, stranger, { viewer });
      if (c.id === "coach.messages.stop") await expectCode(r, 404, "not_found", `${c.id} non-member`);
      else assert.equal((await expectCode(r, 402, "subscription_required", `${c.id} non-member`)).details?.reason, "trial_available");
    }
  });

  it("a lapsed member → 402 expired on member routes, and may still stop their own stream (204)", async () => {
    for (const c of cases) {
      const r = await send(c, owner, { viewer: w.lapsedViewerOf(owner) });
      if (c.id === "coach.messages.stop") {
        assert.equal(r.res.status, 204, c.id);
        assertNoMaxAge(r.res, c.id);
      } else {
        assert.equal((await expectCode(r, 402, "subscription_required", `${c.id} lapsed`)).details?.reason, "expired");
      }
    }
  });

  it("a member who is not a player, and an admin who did not play: 404 on the owner's game, thread and messages", async () => {
    for (const viewer of [w.viewerOf(stranger), w.viewerOf(stranger, { role: "admin" })]) {
      for (const c of cases.filter((x) => x.name !== "hint" && x.name !== "suggestions")) {
        await expectCode(await send(c, stranger, { viewer }), 404, "not_found", `${c.id} ${viewer.role}`);
      }
    }
    const own = await send({ ...cases[0]!, query: { scope: "game", gameRef: strangerGameRef } }, stranger);
    assert.equal(own.res.status, 200, "the stranger's own game");
    for (const c of cases.filter((x) => x.name === "hint" || x.name === "suggestions")) {
      assert.equal((await send(c, stranger)).res.status, 200, `${c.id}: not tied to the owner's rows`);
    }
  });

  it("the owner → 200 / 204 everywhere, never max-age", async () => {
    for (const c of cases) {
      const r = await send(c, owner);
      assert.equal(r.res.status, c.method === "POST" && c.name !== "hint" ? 204 : 200, `${c.id}: ${await r.res.clone().text()}`);
      assertNoMaxAge(r.res, c.id);
    }
  });
});
