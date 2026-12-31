// Coach contracts (phase-07 plan §7.1–§7.3, §7.5): the §7.3 SSE examples parse frame by frame, the order rules of §7.3
// hold for the documented streams (and fail for broken ones), and the request refinements of §7.1 (scope, whatif,
// sizes) behave as written. The examples' elided refs ("cm…") are filled with real-shaped cuids, and `resetsAt` is the
// same instant written in UTC (`IsoDateTime`, API §2.2: instants carry `Z`; the footer label carries the local time).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { COACH_LIMITS, COACH_QUESTION_MAX_CHARS } from "../limits";
import {
  COACH_ASK_MAX_BODY_BYTES,
  COACH_STREAM_EVENT_NAMES,
  CoachAsk,
  CoachContext,
  CoachContextQuery,
  CoachFairUseDetails,
  CoachFeedback,
  CoachHint,
  CoachHintResponse,
  CoachMessageView,
  CoachQuota,
  CoachRetryBody,
  CoachStreamEvent,
  CoachSuggestionsQuery,
  CoachThreadMessagesQuery,
  coachStreamProblems,
  type EngineLine,
  PlyView,
} from "./coach";

const THREAD = "cm3p7thr0001slzpcoach0g01";
const USER_MSG = "cm3p7msg0002slzpusermsg01";
const COACH_MSG = "cm3p7msg0003slzpcoachmsg1";
const GAME = "cm3p7gme0004slzpgame00g01";
const CLIENT_ID = "6f9c1c2e-6c1e-4a51-9d47-0d5b8a6f2b11";

/** The §7.3 examples, verbatim apart from the refs and the UTC instant. */
const EXAMPLE = `id: 0
event: meta
data: {"threadRef":"${THREAD}","userMessageRef":"${USER_MSG}","coachMessageRef":"${COACH_MSG}","model":"llm","replay":false}

id: 1
event: status
data: {"phase":"engine","label":"Checking Nd5 with the engine"}

id: 2
event: sentence
data: {"i":0,"text":"Nd5 gives a knight away: Black takes it with the knight from f6.","verified":true,"checks":[{"san":"Nd5","source":"whatif"},{"san":"Nxd5","source":"tool"}]}

id: 5
event: quota
data: {"state":"ok","scope":null,"period":"month","remainingToday":27,"remainingPeriod":131,"resetsAt":"2026-11-02T18:30:00.000Z","label":"ENGINE-CHECKED ANSWERS"}

id: 6
event: done
data: {"verified":true,"counted":true,"truncated":false,"stopped":false}
`;

type RawFrame = { id: number; event: string; data: unknown };

/** A minimal SSE reader for the tests (the product parser is WEB/lib/sse.ts): CRLF, comments, multi-line data. */
function readFrames(text: string): RawFrame[] {
  const frames: RawFrame[] = [];
  for (const block of text.replace(/\r\n/g, "\n").split(/\n\n+/)) {
    let id = -1;
    let event = "message";
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (line === "" || line.startsWith(":")) continue;
      const colon = line.indexOf(":");
      const field = colon < 0 ? line : line.slice(0, colon);
      const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
      if (field === "id") id = Number(value);
      else if (field === "event") event = value;
      else if (field === "data") data.push(value);
    }
    if (data.length) frames.push({ id, event, data: JSON.parse(data.join("\n")) });
  }
  return frames;
}

function parseAll(frames: RawFrame[]): CoachStreamEvent[] {
  return frames.map((f) => {
    const r = CoachStreamEvent.safeParse({ event: f.event, data: f.data });
    assert.ok(r.success, `${f.event}: ${r.success ? "" : JSON.stringify(r.error.issues)}`);
    return r.data;
  });
}

const quota = {
  state: "ok",
  scope: null,
  period: "month",
  remainingToday: 27,
  remainingPeriod: 131,
  resetsAt: "2026-11-02T18:30:00.000Z",
  label: "ENGINE-CHECKED ANSWERS",
} as const;
const meta = (over: Partial<{ model: "llm" | "stored" | "template"; replay: boolean }> = {}) =>
  ({ event: "meta", data: { threadRef: THREAD, userMessageRef: USER_MSG, coachMessageRef: COACH_MSG, model: "llm", replay: false, ...over } }) as const;
const sentence = (i: number, text = `Sentence ${i}.`): CoachStreamEvent => ({ event: "sentence", data: { i, text, verified: true, checks: [] } });
const engineLine: EngineLine = {
  fen: "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19",
  moveNo: 19,
  sideToMove: "w",
  san: ["Rxf5", "Bh2+", "Kh1"],
  uci: ["f1f5", "g3h2", "g1h1"],
  evalText: "+2.7",
};

describe("coach SSE frames (§7.3)", () => {
  it("parses every §7.3 example frame, in order, with increasing ids", () => {
    const raw = readFrames(EXAMPLE);
    assert.deepEqual(raw.map((f) => f.event), ["meta", "status", "sentence", "quota", "done"]);
    assert.deepEqual(raw.map((f) => f.id), [0, 1, 2, 5, 6]);
    const frames = parseAll(raw);
    assert.deepEqual(coachStreamProblems(frames), []);
    const s = frames[2]!;
    assert.equal(s.event, "sentence");
    if (s.event === "sentence") assert.deepEqual(s.data.checks.map((c) => c.source), ["whatif", "tool"]);
  });

  it("reads the same stream with CRLF line ends and ping comments", () => {
    const crlf = `: ping\r\n\r\n${EXAMPLE.replace(/\n/g, "\r\n")}`;
    assert.deepEqual(parseAll(readFrames(crlf)).map((f) => f.event), ["meta", "status", "sentence", "quota", "done"]);
  });

  it("knows exactly the nine frame names of the union", () => {
    assert.deepEqual([...COACH_STREAM_EVENT_NAMES].sort(), ["annotation", "done", "error", "fallback", "meta", "quota", "retract", "sentence", "status"]);
    for (const name of COACH_STREAM_EVENT_NAMES) {
      assert.equal(CoachStreamEvent.safeParse({ event: name, data: {} }).success, false, `${name} needs its data`);
    }
    assert.equal(CoachStreamEvent.safeParse({ event: "token", data: { text: "Nd5" } }).success, false, "no token streaming (D1)");
  });

  it("never carries an unverified sentence, an over-long sentence or an unknown check source", () => {
    const ok = sentence(0, "Rxf5 wins the bishop.").data;
    assert.equal(CoachStreamEvent.safeParse({ event: "sentence", data: ok }).success, true);
    assert.equal(CoachStreamEvent.safeParse({ event: "sentence", data: { ...ok, verified: false } }).success, false);
    assert.equal(CoachStreamEvent.safeParse({ event: "sentence", data: { ...ok, text: "x".repeat(401) } }).success, false);
    assert.equal(CoachStreamEvent.safeParse({ event: "sentence", data: { ...ok, text: "" } }).success, false);
    assert.equal(CoachStreamEvent.safeParse({ event: "sentence", data: { ...ok, checks: [{ san: "Rxf5", source: "llm" }] } }).success, false);
  });

  it("parses the other frames: writing/rechecking status, annotation, retract, fallback, error, the replay meta", () => {
    const frames = [
      meta({ model: "stored", replay: true }),
      { event: "status", data: { phase: "rechecking", label: "Re-checking the answer" } },
      { event: "annotation", data: { i: 0, arrows: [{ from: "f1", to: "f5", tone: "pv-1" }], squares: ["f5"], line: { fen: engineLine.fen, san: ["Rxf5"], uci: ["f1f5"] } } },
      { event: "retract", data: { fromIndex: 0, reason: "unverified" } },
      { event: "fallback", data: { reason: "unverified", text: "I'm not certain about this one. Here is the engine's best line instead.", engineLine } },
      { event: "fallback", data: { reason: "paused", text: "The coach is taking a short break.", engineLine: null } },
      { event: "error", data: { code: "upstream_error", retryable: true } },
    ];
    for (const f of frames) assert.equal(CoachStreamEvent.safeParse(f).success, true, f.event);
    assert.equal(CoachStreamEvent.safeParse({ event: "retract", data: { fromIndex: 0, reason: "user" } }).success, false);
    assert.equal(CoachStreamEvent.safeParse({ event: "fallback", data: { reason: "overloaded", text: "x", engineLine: null } }).success, false);
    assert.equal(CoachStreamEvent.safeParse({ event: "error", data: { code: "rate_limited", retryable: true } }).success, false, "frame codes, not HTTP codes");
    assert.equal(
      CoachStreamEvent.safeParse({ event: "annotation", data: { i: 0, arrows: [], squares: ["f9"], line: null } }).success,
      false,
      "squares are a1…h8",
    );
  });
});

describe("coachStreamProblems (§7.3 order guarantees)", () => {
  const done = (over: Partial<{ verified: boolean; counted: boolean; truncated: boolean; stopped: boolean }> = {}) =>
    ({ event: "done", data: { verified: true, counted: true, truncated: false, stopped: false, ...over } }) as const;
  const status = { event: "status", data: { phase: "writing" } } as const;
  const q = { event: "quota", data: quota } as const;

  it("accepts a regenerate: retract from 0 restarts the indexes", () => {
    const stream = parseAll(
      [meta(), status, sentence(0), sentence(1), { event: "retract", data: { fromIndex: 0, reason: "unverified" } }, { event: "status", data: { phase: "rechecking" } }, sentence(0), sentence(1), { event: "annotation", data: { i: 1, arrows: [], squares: [], line: null } }, q, done()].map(
        (f) => ({ id: 0, event: f.event, data: f.data }),
      ),
    );
    assert.deepEqual(coachStreamProblems(stream), []);
  });

  it("accepts the §7.5 replay (meta stored, sentences at once, quota, done not counted) and a fallback answer", () => {
    const replay: CoachStreamEvent[] = [meta({ model: "stored" }), status, sentence(0), sentence(1), q, done({ counted: false })];
    assert.deepEqual(coachStreamProblems(replay), []);
    const fallback: CoachStreamEvent[] = [
      meta({ model: "template" }),
      status,
      { event: "fallback", data: { reason: "paused", text: "The coach is taking a short break.", engineLine } },
      q,
      done({ verified: false, counted: false }),
    ];
    assert.deepEqual(coachStreamProblems(fallback), []);
    assert.deepEqual(coachStreamProblems([meta(), status, { event: "error", data: { code: "upstream_error", retryable: true } }]), []);
  });

  it("names each broken rule", () => {
    assert.deepEqual(coachStreamProblems([]), ["empty stream"]);
    assert.match(coachStreamProblems([status, meta(), q, done()]).join(" "), /first frame is status/);
    assert.match(coachStreamProblems([meta(), sentence(0), q, done()]).join(" "), /sentence before any status/);
    assert.match(coachStreamProblems([meta(), status, sentence(1), q, done()]).join(" "), /i=1, expected 0/);
    assert.match(coachStreamProblems([meta(), status, sentence(0), sentence(0), q, done()]).join(" "), /i=0, expected 1/);
    assert.match(
      coachStreamProblems([meta(), status, sentence(0), { event: "annotation", data: { i: 1, arrows: [], squares: [], line: null } }, q, done()]).join(" "),
      /annotation for sentence 1/,
    );
    assert.match(coachStreamProblems([meta(), status, sentence(0), q, status, done()]).join(" "), /quota not immediately before done/);
    assert.match(coachStreamProblems([meta(), status, sentence(0)]).join(" "), /no terminal frame/);
    assert.match(coachStreamProblems([meta(), status, done(), status]).join(" "), /after the terminal frame/);
    assert.match(coachStreamProblems([meta(), meta(), status, done()]).join(" "), /a second meta/);
    assert.match(
      coachStreamProblems([meta(), status, sentence(0), { event: "retract", data: { fromIndex: 3, reason: "unverified" } }, done()]).join(" "),
      /retract from 3/,
    );
  });
});

describe("coach requests (§7.1)", () => {
  const ask = { clientId: CLIENT_ID, gameRef: GAME, ply: 36, kind: "typed", question: "Why was 19.Qd2 a miss?" } as const;

  it("CoachAsk: scope defaults to game, which needs gameRef and ply; general needs neither", () => {
    assert.equal(CoachAsk.parse(ask).scope, "game");
    assert.equal(CoachAsk.safeParse({ ...ask, ply: undefined }).success, false);
    assert.equal(CoachAsk.safeParse({ ...ask, gameRef: undefined }).success, false);
    assert.equal(CoachAsk.safeParse({ clientId: CLIENT_ID, scope: "general", kind: "chip", chipKey: "study_week", question: "What should I study this week?" }).success, true);
  });

  it("CoachAsk: whatif needs a UCI move; the question is trimmed and 1…500 characters; unknown keys are refused", () => {
    assert.equal(CoachAsk.safeParse({ ...ask, kind: "whatif", question: "What if Nd5?" }).success, false);
    assert.equal(CoachAsk.safeParse({ ...ask, kind: "whatif", question: "What if Nd5?", whatIfUci: "c3d5" }).success, true);
    assert.equal(CoachAsk.safeParse({ ...ask, kind: "whatif", question: "What if Nd5?", whatIfUci: "Nd5" }).success, false);
    assert.equal(CoachAsk.parse({ ...ask, question: "  Why?  " }).question, "Why?");
    assert.equal(CoachAsk.safeParse({ ...ask, question: "   " }).success, false);
    assert.equal(CoachAsk.safeParse({ ...ask, question: "q".repeat(COACH_QUESTION_MAX_CHARS) }).success, true);
    assert.equal(CoachAsk.safeParse({ ...ask, question: "q".repeat(COACH_QUESTION_MAX_CHARS + 1) }).success, false);
    assert.equal(CoachAsk.safeParse({ ...ask, clientId: "not-a-uuid" }).success, false);
    assert.equal(CoachAsk.safeParse({ ...ask, opponentName: "x" }).success, false, "strict");
    assert.equal(CoachAsk.safeParse({ ...ask, chipKey: "Why Bad!" }).success, false, "chip keys, not labels");
    assert.equal(COACH_ASK_MAX_BODY_BYTES, 32_768);
    assert.ok(Buffer.byteLength(JSON.stringify({ ...ask, question: "♞".repeat(COACH_QUESTION_MAX_CHARS) })) < COACH_ASK_MAX_BODY_BYTES);
  });

  it("CoachContextQuery: game scope needs gameRef; ply is coerced from the query string; strict", () => {
    assert.deepEqual(CoachContextQuery.parse({ gameRef: GAME, ply: "36", explain: "1" }), { scope: "game", gameRef: GAME, ply: 36, explain: "1" });
    assert.equal(CoachContextQuery.safeParse({ scope: "game" }).success, false);
    assert.equal(CoachContextQuery.parse({ scope: "general" }).scope, "general");
    assert.equal(CoachContextQuery.safeParse({ gameRef: GAME, ply: "-1" }).success, false);
    assert.equal(CoachContextQuery.safeParse({ gameRef: GAME, q: "why" }).success, false, "q stays in the page URL, never the API");
  });

  it("CoachThreadMessagesQuery, CoachSuggestionsQuery, CoachRetryBody, CoachFeedback, CoachHint", () => {
    assert.deepEqual(CoachThreadMessagesQuery.parse({}), { limit: 20 });
    assert.equal(CoachThreadMessagesQuery.safeParse({ limit: "31" }).success, false);
    assert.equal(CoachThreadMessagesQuery.safeParse({ before: "bad cursor!" }).success, false);
    assert.deepEqual(CoachSuggestionsQuery.parse({}), { scope: "general" });
    assert.equal(CoachSuggestionsQuery.safeParse({ scope: "game" }).success, false);
    assert.deepEqual(CoachRetryBody.parse(undefined), {});
    assert.equal(CoachRetryBody.safeParse({ force: true }).success, false);
    assert.equal(CoachFeedback.safeParse({ rating: "down", reason: "wrong_move", note: "Rxf5 is not legal there" }).success, true);
    assert.equal(CoachFeedback.safeParse({ rating: "meh" }).success, false);
    assert.equal(CoachFeedback.safeParse({ rating: "up", note: "x".repeat(301) }).success, false);
    const hint = { fen: engineLine.fen, level: 2, bestUci: "f1f5", pv: ["f1f5", "g3h2"] };
    assert.equal(CoachHint.safeParse(hint).success, true);
    assert.equal(CoachHint.safeParse({ ...hint, level: 3 }).success, false);
    assert.equal(CoachHint.safeParse({ ...hint, pv: Array(7).fill("f1f5") }).success, false);
    assert.equal(CoachHintResponse.safeParse({ text: "Look at the bishop on f5.", verified: true, highlight: ["f5"] }).success, true);
    assert.equal(CoachHintResponse.safeParse({ text: "x", verified: true, highlight: ["f5", "f1", "g3"] }).success, false);
  });
});

describe("coach payloads (§7.1, §8.9)", () => {
  it("CoachQuota: UTC instants only, the four states, the four scopes, a ≤ 60-character label", () => {
    assert.equal(CoachQuota.safeParse(quota).success, true);
    assert.equal(CoachQuota.safeParse({ ...quota, resetsAt: "2026-11-03T00:00:00+05:30" }).success, false, "API instants carry Z");
    assert.equal(CoachQuota.safeParse({ ...quota, state: "reached", scope: "trial", period: "trial", remainingToday: 0, remainingPeriod: 0, label: "FAIR-USE PAUSE" }).success, true);
    assert.equal(CoachQuota.safeParse({ ...quota, scope: "burst" }).success, false, "burst is rate_limited, not fair use");
    assert.equal(CoachQuota.safeParse({ ...quota, remainingToday: -1 }).success, false);
    assert.equal(CoachQuota.safeParse({ ...quota, label: "L".repeat(61) }).success, false);
    assert.equal(CoachFairUseDetails.safeParse({ resetsAt: "2026-12-01T00:00:00.000Z", scope: "month" }).success, true);
    assert.equal(CoachFairUseDetails.safeParse({ resetsAt: "2026-12-01T00:00:00.000Z" }).success, false);
  });

  it("COACH_LIMITS is exactly §7.1 (D6)", () => {
    assert.deepEqual(COACH_LIMITS, {
      burst: { limit: 5, windowSec: 60 },
      member: { perDay: 30, perMonth: 150, costMicroUsdPerMonth: 1_500_000 },
      trial: { perDay: 10, perTrial: 40, costMicroUsdPerTrial: 400_000 },
      lowAt: 5,
    });
  });

  it("a G-01 context with a fallback answer, a rated answer and a plyView parses; limits pin 500", () => {
    const now = "2026-11-02T09:30:00.000Z";
    const user = { ref: USER_MSG, role: "user", kind: "explain", status: "complete", ply: 36, text: "Explain 19.Qd2", sentences: [], verified: false, fallback: null, annotations: null, rating: null, createdAt: now };
    const coach = {
      ...user,
      ref: COACH_MSG,
      role: "coach",
      text: null,
      sentences: [{ t: "19.Qd2 missed Rxf5, which wins the bishop on f5.", v: true }],
      verified: true,
      annotations: { arrows: [{ from: "f1", to: "f5", tone: "pv-1" }], squares: ["f5"], line: null },
      rating: "up",
    };
    const fallback = { ...coach, ref: "cm3p7msg0005slzpcoachmsg2", status: "fallback", sentences: [], verified: false, rating: null, fallback: { reason: "timeout", text: "The coach is offline right now, so this answer isn't verified.", engineLine } };
    const plyView = {
      ply: 36,
      position: { fen: engineLine.fen, sideToMove: "w", orient: "w", lastMove: { from: "d6", to: "g3", san: "Bg3" }, label: "After 18…Bg3 · White to move" },
      explain: { ply: 36, san: "Qd2", judgement: "miss", label: "Miss", question: "Why was 19.Qd2 a miss?", cached: false },
      starter: { sentences: ["I've been through your game against your opponent."] },
      suggestions: [{ key: "why_bad", label: "Why was this bad?" }, { key: "best_move", label: "What was the best move?" }],
      engineLine,
    };
    const context = {
      scope: "game",
      thread: { ref: THREAD, title: "vs tal_fan_77" },
      messages: [user, coach, fallback],
      nextCursor: null,
      game: { ref: GAME, opponentName: "tal_fan_77", userColor: "w", result: "0-1", openingName: "Two Knights Defense" },
      analysis: { status: "done", gradedPlies: 64, totalPlies: 64 },
      quota,
      limits: { questionMaxChars: 500 },
      plyView,
    };
    assert.equal(PlyView.safeParse(plyView).success, true);
    for (const m of [user, coach, fallback]) assert.equal(CoachMessageView.safeParse(m).success, true, m.ref);
    const parsed = CoachContext.safeParse(context);
    assert.ok(parsed.success, parsed.success ? "" : JSON.stringify(parsed.error.issues));
    assert.equal(CoachContext.safeParse({ ...context, limits: { questionMaxChars: 400 } }).success, false);
    assert.equal(CoachContext.safeParse({ ...context, messages: Array(21).fill(user) }).success, false, "page 0 is ≤ 20");
    assert.equal(CoachMessageView.safeParse({ ...coach, sentences: [{ t: "x", v: "yes" }] }).success, false);
    assert.equal(CoachMessageView.safeParse({ ...coach, createdAt: "2026-11-02" }).success, false);
  });
});
