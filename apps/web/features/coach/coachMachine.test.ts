// coachMachine (phase-07 plan §4.2.3, §12.1): every action of the reducer, driven by the G-01 fixtures and the real
// SSE parser (scripted server frames → readSse wire form → frameAction → coachReducer). Covers the retract index reset,
// the quota patch, ENTITLEMENT → paywall, Stop during the engine phase, offline and online, and `stopped`.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CoachAsk as CoachAskSchema, type CoachStreamEvent } from "@repo/contracts/http/coach";
import { SseParser } from "@/lib/sse";
import {
  activeTurn,
  boardMover,
  boardState,
  canAsk,
  chipsDisabled,
  coachReducer,
  composerView,
  footerLabel,
  frameAction,
  initCoach,
  lastQuestion,
  limitView,
  liveRefs,
  needsRecovery,
  IN_FLIGHT_WAIT_MS,
  sanitizeQuestion,
  questionOver,
  turnAnnotation,
  turnText,
  type CoachAction,
  type CoachInit,
  type CoachState,
  type CoachTurn,
} from "./coachMachine";
import {
  FIXTURE_NOW,
  G01_GAME_REF,
  G01_THREAD_REF,
  fixtureContext,
  fixtureFrames,
  fixtureMessages,
  fixtureQuota,
  framesToSse,
  g01Annotation,
  g01Answer,
  g01PlyView,
  generalPlyView,
  type StreamScript,
} from "./fixtures";

const T0 = FIXTURE_NOW;
const CID = "6f1c2b8e-7a3d-4c55-9e10-2b3c4d5e6f70";
const CID2 = "0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";

function init(over: Partial<CoachInit> = {}): CoachState {
  return initCoach({
    scope: "game",
    gameRef: G01_GAME_REF,
    threadRef: null,
    plyView: g01PlyView(),
    analysisStatus: "done",
    quota: fixtureQuota("ok"),
    explain: false,
    online: true,
    now: T0,
    ...over,
  });
}

const run = (s: CoachState, ...actions: CoachAction[]) => actions.reduce(coachReducer, s);
const ask = (question: string, extra: Partial<{ kind: "chip" | "typed" | "whatif" | "explain"; chipKey: string; whatIfUci: string }> = {}, clientId = CID, now = T0): CoachAction => ({
  type: "ASK",
  clientId,
  now,
  ask: { kind: extra.kind ?? "chip", question, chipKey: extra.chipKey, whatIfUci: extra.whatIfUci },
});

/** Server frames → wire → the client parser → actions (what useCoachStream does). */
function streamActions(frames: readonly CoachStreamEvent[], clientId = CID, now = T0): CoachAction[] {
  return new SseParser().push(framesToSse(frames)).map((m, k) => frameAction(clientId, m, now + 100 * (k + 1)));
}
const play = (s: CoachState, script: StreamScript, clientId = CID) => run(s, ...streamActions(fixtureFrames(script), clientId));
const turn = (s: CoachState, i = -1) => s.entries.filter((e): e is CoachTurn => e.type === "turn").at(i)!;

describe("turnAnnotation (Show on board)", () => {
  it("merges every sentence's frame as the stored row does: arrows (≤ 4, distinct), squares (≤ 6), the first line", () => {
    const line = { fen: "8/8/8/8/8/8/8/8 w - - 0 1", san: ["Rxf5"], uci: ["f1f5"] };
    const frames = [
      { i: 0, arrows: [], squares: ["f5"], line: null },
      { i: 1, arrows: [{ from: "f1", to: "f5", tone: "pv-1" as const }, { from: "d1", to: "d2", tone: "bad" as const }], squares: [], line },
      { i: 2, arrows: [{ from: "f1", to: "f5", tone: "pv-1" as const }], squares: ["g3"], line: null },
    ];
    assert.deepEqual(turnAnnotation({ annotations: frames }), {
      arrows: [{ from: "f1", to: "f5", tone: "pv-1" }, { from: "d1", to: "d2", tone: "bad" }],
      squares: ["f5", "g3"],
      line,
    });
    assert.equal(turnAnnotation({ annotations: [] }), null);
    const many = Array.from({ length: 6 }, (_, i) => ({ i, arrows: [{ from: "a1", to: `a${i + 2}`, tone: "neutral" as const }], squares: [`h${i + 1}`, `g${i + 1}`], line: null }));
    const m = turnAnnotation({ annotations: many })!;
    assert.equal(m.arrows.length, 4);
    assert.equal(m.squares.length, 6);
  });
});

describe("init", () => {
  it("suggested by default; explain=1 prefills the explain question; not_ready while analysis runs", () => {
    const s = init();
    assert.equal(s.phase, "suggested");
    assert.equal(s.draft, "");
    assert.equal(s.ply, 36);
    const e = init({ explain: true });
    assert.equal(e.phase, "explain");
    assert.equal(e.draft, "Why was 19.Qd2 a miss?");
    assert.equal(e.explainOpen, true);
    assert.equal(init({ explain: true, plyView: g01PlyView({ explain: false }) }).phase, "suggested", "no label: no card");
    assert.equal(init({ analysisStatus: "running", analysisPct: 64 }).phase, "not_ready");
    assert.equal(init({ analysisStatus: "failed" }).phase, "not_ready");
    assert.equal(init({ scope: "general", plyView: generalPlyView(), analysisStatus: "none" }).phase, "suggested");
  });

  it("offline at load; a quota already reached; the B26 read-only paywall; a restored draft", () => {
    assert.equal(init({ online: false }).phase, "offline");
    const capped = init({ quota: fixtureQuota("day") });
    assert.equal(capped.phase, "ratelimit");
    assert.deepEqual(limitView(capped, T0), { kind: "fair_use", scope: "day", resetsAt: "2026-11-18T18:30:00.000Z", msLeft: 8.5 * 3_600_000 });
    const lapsed = init({ paywallOnLoad: "expired" });
    assert.equal(lapsed.phase, "paywall");
    assert.deepEqual(lapsed.paywall, { reason: "expired", trigger: "on_load", sheetOpen: true });
    assert.equal(init({ draft: "Is Rxf5 safe?" }).phase, "typing");
  });
});

describe("INPUT", () => {
  it("typing ↔ suggested; editing the explain question leaves explain; the draft is kept whole over 500 (D4)", () => {
    let s = run(init(), { type: "INPUT", text: "What if Nd5?" });
    assert.equal(s.phase, "typing");
    s = run(s, { type: "INPUT", text: "   " });
    assert.equal(s.phase, "suggested");
    let e = run(init({ explain: true }), { type: "INPUT", text: "Why was 19.Qd2 a miss, really?" });
    assert.equal(e.phase, "typing");
    e = run(e, { type: "INPUT", text: "Why was 19.Qd2 a miss?" });
    assert.equal(e.phase, "explain");
    assert.equal(run(init(), { type: "INPUT", text: "x".repeat(600) }).draft.length, 600, "never cut: the composer blocks Send instead");
  });

  it("while busy the draft changes but the phase does not", () => {
    const s = run(init(), ask("What’s the plan here?", { chipKey: "plan" }), { type: "INPUT", text: "next" });
    assert.equal(s.phase, "sending");
    assert.equal(s.draft, "next");
  });
});

describe("ASK → stream → DONE (the normal path)", () => {
  it("adds the user bubble at once, requests the send, then thinking → streaming → answered", () => {
    let s = run(init(), { type: "INPUT", text: "old draft" }, ask("Why was 19.Qd2 a miss?", { chipKey: "why_marked" }));
    assert.equal(s.phase, "sending");
    assert.equal(s.draft, "");
    assert.equal(turn(s).question, "Why was 19.Qd2 a miss?");
    assert.equal(turn(s).showQuestion, true);
    assert.deepEqual(composerView(s), { inputDisabled: false, sendEnabled: true, mode: "stop", placeholder: "ask" });
    assert.equal(chipsDisabled(s), true);
    assert.equal(boardMover(s), null);
    assert.equal(boardState(s.phase), "streaming");
    // The request body is a valid CO-3 body for the game thread.
    assert.equal(s.request?.type, "ask");
    const body = CoachAskSchema.parse(s.request?.type === "ask" ? s.request.body : null);
    assert.deepEqual(body, { clientId: CID, scope: "game", gameRef: G01_GAME_REF, ply: 36, kind: "chip", chipKey: "why_marked", question: "Why was 19.Qd2 a miss?" });

    const actions = streamActions(fixtureFrames({ kind: "answer", key: "why_marked" }));
    s = coachReducer(s, actions[0]!); // meta
    assert.equal(s.phase, "thinking");
    assert.equal(s.threadRef, G01_THREAD_REF);
    assert.ok(turn(s).coachMessageRef);
    s = coachReducer(s, actions[1]!); // status thinking
    assert.equal(s.phase, "thinking");
    s = coachReducer(s, actions[2]!); // sentence 0
    assert.equal(s.phase, "streaming");
    assert.equal(turn(s).firstSentenceAt, T0 + 300);
    s = run(s, ...actions.slice(3));
    assert.equal(s.phase, "answered");
    assert.equal(turn(s).status, "complete");
    assert.equal(turn(s).sentences.length, 4);
    assert.equal(turnText(turn(s)), g01Answer("why_marked").sentences.join(" "));
    assert.equal(turn(s).annotations.length, 1);
    assert.equal(turn(s).done?.verified, true);
    assert.equal(s.active, null);
    assert.equal(s.request, null);
    assert.equal(canAsk(s), true);
    assert.equal(boardMover(s), "w");
    assert.equal(lastQuestion(s), "Why was 19.Qd2 a miss?");
  });

  it("refuses empty questions, a what-if without a move, and asks while busy", () => {
    const s = init();
    assert.equal(run(s, ask(" \u0007 ")), s);
    assert.equal(run(s, ask("What if Nd5?", { kind: "whatif" })), s);
    const busy = run(s, ask("What’s the plan here?"));
    assert.equal(run(busy, ask("again", {}, CID2)), busy);
  });

  it("what-if: the marker shows until the next question; the general thread sends the game only for a what-if", () => {
    let s = run(init(), ask("What if Nd5?", { kind: "whatif", whatIfUci: "c3d5", chipKey: "what_if" }));
    assert.deepEqual(s.whatIf, { uci: "c3d5", question: "What if Nd5?" });
    s = play(s, { kind: "answer", key: "what_if" });
    assert.equal(s.phase, "answered");
    s = run(s, ask("What’s the plan here?", {}, CID2));
    assert.equal(s.whatIf, null);
    const g = initCoach({ scope: "general", gameRef: G01_GAME_REF, threadRef: null, plyView: generalPlyView(), analysisStatus: "done", quota: fixtureQuota("ok"), explain: false, online: true });
    const chip = run(g, ask("Why did I lose my last game?", { chipKey: "lost_last" }));
    assert.deepEqual(chip.request?.type === "ask" && chip.request.body, { clientId: CID, scope: "general", kind: "chip", chipKey: "lost_last", question: "Why did I lose my last game?" });
    const whatIf = run(g, ask("What if Nd5?", { kind: "whatif", whatIfUci: "c3d5" }));
    assert.equal(whatIf.request?.type === "ask" && whatIf.request.body.gameRef, G01_GAME_REF);
    CoachAskSchema.parse(whatIf.request?.type === "ask" ? whatIf.request.body : null);
  });

  it("explain: the card button sends the explain question and hides the card", () => {
    let s = init({ explain: true });
    s = run(s, ask("Why was 19.Qd2 a miss?", { kind: "explain" }));
    assert.equal(s.explainOpen, false);
    assert.equal(s.request?.type === "ask" && s.request.body.kind, "explain");
    s = play(s, { kind: "stored" });
    assert.equal(s.phase, "answered");
    assert.equal(turn(s).source, "stored");
    assert.equal(turn(s).done?.counted, false);
  });

  it("the thread ref from meta rides on the next question", () => {
    let s = play(run(init(), ask("What’s the plan here?")), { kind: "answer", key: "plan" });
    s = run(s, ask("And then?", { kind: "typed" }, CID2));
    assert.equal(s.request?.type === "ask" && s.request.body.threadRef, G01_THREAD_REF);
  });
});

describe("STATUS / SENTENCE / ANNOTATION / RETRACT", () => {
  it("engine status shows its label; writing without sentences stays thinking", () => {
    let s = run(init(), ask("What if Nd5?", { kind: "whatif", whatIfUci: "c3d5" }));
    const a = streamActions(fixtureFrames({ kind: "answer", key: "what_if" }));
    s = run(s, a[0]!, a[1]!);
    assert.equal(s.phase, "engine");
    assert.equal(turn(s).statusLabel, "Checking Nd5 with the engine");
    s = run(s, a[2]!); // writing
    assert.equal(s.phase, "thinking");
    s = run(s, a[3]!);
    assert.equal(s.phase, "streaming");
    assert.equal(turn(s).statusLabel, null);
  });

  it("retract drops sentences from fromIndex, shows re-checking, and the index restarts there", () => {
    let s = run(init(), ask("What’s the plan here?"));
    const a = streamActions(fixtureFrames({ kind: "regenerate", key: "plan" }));
    s = run(s, ...a.slice(0, 4)); // meta, status, sentence 0, sentence 1
    assert.equal(turn(s).sentences.length, 2);
    s = run(s, a[4]!); // retract fromIndex 1
    assert.equal(s.phase, "retracting");
    assert.deepEqual(turn(s).sentences.map((x) => x.i), [0]);
    s = run(s, a[5]!); // status rechecking
    assert.equal(s.phase, "retracting");
    s = run(s, ...a.slice(6));
    assert.equal(s.phase, "answered");
    assert.deepEqual(turn(s).sentences.map((x) => x.i), [0, 1, 2]);
    assert.deepEqual(turn(s).sentences.map((x) => x.text), g01Answer("plan").sentences);
  });

  it("a retract also drops the annotations it covers and hides them from the board", () => {
    let s = run(init(), ask("Why was 19.Qd2 a miss?"));
    const ann = { ...g01Annotation("why_marked"), i: 0 };
    s = run(
      s,
      ...streamActions(fixtureFrames({ kind: "answer", key: "why_marked" }).slice(0, 3)),
      { type: "ANNOTATION", clientId: CID, now: T0, frame: ann },
      { type: "ANNOTATION", clientId: CID, now: T0, frame: { ...ann, squares: ["f1"] } },
    );
    assert.deepEqual(turn(s).annotations.map((x) => x.squares), [["f1"]], "same index replaces");
    s = run(s, { type: "SHOW_ON_BOARD", key: turn(s).id, annotation: ann }, { type: "RETRACT", clientId: CID, now: T0, frame: { fromIndex: 0, reason: "unverified" } });
    assert.deepEqual(turn(s).annotations, []);
    assert.equal(s.shown, null);
  });

  it("protocol violations end the stream: a sentence out of order, an annotation ahead of its sentence, a retract past the end", () => {
    const base = run(init(), ask("What’s the plan here?"), ...streamActions(fixtureFrames({ kind: "answer", key: "plan" }).slice(0, 2)));
    const outOfOrder = run(base, { type: "SENTENCE", clientId: CID, now: T0, frame: { i: 1, text: "x", verified: true, checks: [] } });
    assert.equal(outOfOrder.phase, "stream_error");
    assert.deepEqual(turn(outOfOrder).error, { code: "protocol", retryable: true });
    const unverified = run(base, { type: "SENTENCE", clientId: CID, now: T0, frame: { i: 0, text: "x", verified: false as true, checks: [] } });
    assert.equal(unverified.phase, "stream_error", "an unverified sentence is never painted");
    assert.deepEqual(turn(unverified).sentences, []);
    assert.equal(run(base, { type: "ANNOTATION", clientId: CID, now: T0, frame: { ...g01Annotation("plan"), i: 0 } }).phase, "stream_error");
    assert.equal(run(base, { type: "RETRACT", clientId: CID, now: T0, frame: { fromIndex: 2, reason: "unverified" } }).phase, "stream_error");
    assert.equal(frameAction(CID, { event: "token", data: "{}" }, T0).type, "STREAM_ERROR");
    assert.deepEqual(frameAction(CID, { event: "sentence", data: "{not json" }, T0), { type: "STREAM_ERROR", clientId: CID, now: T0, code: "protocol", retryable: true });
  });

  it("frames of another request (stopped, aborted) are ignored", () => {
    const s = run(init(), ask("What’s the plan here?"));
    for (const a of streamActions(fixtureFrames({ kind: "answer", key: "plan" }), CID2)) assert.equal(coachReducer(s, a), s);
  });
});

describe("FALLBACK / DONE / STREAM_ERROR / RECOVER", () => {
  it("fallback then done → fallback, no VERIFIED, not counted", () => {
    for (const reason of ["unverified", "upstream", "timeout", "refusal", "engine_unavailable", "paused"] as const) {
      const s = play(run(init(), ask("Why was 19.Qd2 a miss?")), { kind: "fallback", reason });
      assert.equal(s.phase, "fallback", reason);
      assert.equal(boardState(s.phase), "error");
      assert.equal(turn(s).fallback?.reason, reason);
      assert.equal(turn(s).done?.verified, false);
      assert.equal(turn(s).sentences.length, 0);
    }
  });

  it("an error frame mid-answer keeps the sentences already shown; Try again re-answers through CO-4", () => {
    let s = play(run(init(), ask("Why was 19.Qd2 a miss?")), { kind: "error", code: "upstream_error" });
    assert.equal(s.phase, "stream_error");
    assert.equal(turn(s).sentences.length, 2);
    assert.deepEqual(turn(s).error, { code: "upstream_error", retryable: true });
    const ref = turn(s).coachMessageRef!;
    s = run(s, { type: "RETRY", clientId: CID2, now: T0 + 5_000, target: { turnId: turn(s).id } });
    assert.equal(s.phase, "sending");
    assert.deepEqual(s.request, { seq: 2, type: "retry", clientId: CID2, ref });
    assert.equal(turn(s).sentences.length, 0, "the new answer replaces the bubble");
    assert.equal(s.entries.length, 1);
    s = play(s, { kind: "answer", key: "why_marked" }, CID2);
    assert.equal(s.phase, "answered");
    assert.equal(turn(s).retryOf, ref);
  });

  it("the idle watchdog and a network drop → stream_error; with a coach message the hook recovers it from CO-5", () => {
    let s = run(init(), ask("Why was 19.Qd2 a miss?"), ...streamActions(fixtureFrames({ kind: "answer", key: "why_marked" }).slice(0, 4)));
    s = run(s, { type: "STREAM_ERROR", clientId: CID, now: T0 + 25_000, code: "idle", retryable: true });
    assert.equal(s.phase, "stream_error");
    const ref = needsRecovery(s);
    assert.equal(ref, turn(s).coachMessageRef);
    const persisted = { ...fixtureMessages(1)[1]!, ref: ref! };
    s = run(s, { type: "RECOVER", message: persisted });
    assert.equal(s.phase, "answered");
    assert.equal(turn(s).status, "complete");
    assert.equal(turn(s).sentences.length, 4);
    assert.equal(needsRecovery(s), null);
  });

  it("a fallback received before the stream died is the answer", () => {
    const frames = fixtureFrames({ kind: "fallback", reason: "upstream" }).slice(0, 3);
    const s = run(run(init(), ask("Why was 19.Qd2 a miss?")), ...streamActions(frames), { type: "STREAM_ERROR", clientId: CID, now: T0, code: "network", retryable: true });
    assert.equal(s.phase, "fallback");
  });

  it("RECOVER ignores user messages, unknown refs, still-streaming rows and turns already complete", () => {
    const s = play(run(init(), ask("Why was 19.Qd2 a miss?")), { kind: "answer", key: "why_marked" });
    const m = fixtureMessages(1)[1]!;
    assert.equal(run(s, { type: "RECOVER", message: m }), s);
    assert.equal(run(s, { type: "RECOVER", message: { ...m, ref: turn(s).coachMessageRef! } }), s);
    assert.equal(run(s, { type: "RECOVER", message: { ...fixtureMessages(1)[0]!, ref: turn(s).coachMessageRef! } }), s);
  });
});

describe("STOP", () => {
  it("Stop during the engine phase: stopped, sentences kept, the beacon target is the coach message", () => {
    let s = run(init(), ask("What if Nd5?", { kind: "whatif", whatIfUci: "c3d5" }));
    const a = streamActions(fixtureFrames({ kind: "answer", key: "what_if" }));
    s = run(s, a[0]!, a[1]!);
    assert.equal(s.phase, "engine");
    const target = activeTurn(s)!;
    assert.ok(target.coachMessageRef, "the hook sends the beacon to this ref");
    s = run(s, { type: "STOP", now: T0 + 2_000 });
    assert.equal(s.phase, "stopped");
    assert.equal(boardState(s.phase), "suggested");
    assert.equal(turn(s).status, "stopped");
    assert.equal(s.active, null);
    assert.equal(canAsk(s), true);
    // Late frames from the aborted request change nothing.
    assert.equal(run(s, ...a.slice(2)), s);
  });

  it("Stop mid-sentence keeps the verified sentences; Stop before meta has no beacon target; Stop when idle is a no-op", () => {
    let s = run(init(), ask("Why was 19.Qd2 a miss?"), ...streamActions(fixtureFrames({ kind: "answer", key: "why_marked" }).slice(0, 4)));
    s = run(s, { type: "STOP", now: T0 });
    assert.equal(turn(s).sentences.length, 2);
    assert.equal(s.phase, "stopped");
    const early = run(init(), ask("Why was 19.Qd2 a miss?"));
    assert.equal(activeTurn(early)?.coachMessageRef, null);
    assert.equal(run(early, { type: "STOP", now: T0 }).phase, "stopped");
    const idle = init();
    assert.equal(run(idle, { type: "STOP", now: T0 }), idle);
  });

  it("done{stopped:true} (the beacon path) → stopped; Try again after it re-answers the coach message through CO-4", () => {
    let s = run(init(), ask("Why was 19.Qd2 a miss?"));
    s = run(s, ...streamActions(fixtureFrames({ kind: "answer", key: "why_marked" }).slice(0, 3)), { type: "DONE", clientId: CID, now: T0, frame: { verified: true, counted: false, truncated: false, stopped: true } });
    assert.equal(s.phase, "stopped");
    const ref = turn(s).coachMessageRef!;
    const again = run(s, { type: "RETRY", clientId: CID2, now: T0, target: { turnId: turn(s).id } });
    assert.deepEqual(again.request, { seq: 2, type: "retry", clientId: CID2, ref });
  });

  it("M4: Stop after meta but before any text → Try again uses CO-4 retry on the coach message", () => {
    let s = run(init(), ask("Why was 19.Qd2 a miss?"));
    s = run(s, ...streamActions(fixtureFrames({ kind: "answer", key: "why_marked" }).slice(0, 1)));
    assert.equal(turn(s).sentences.length, 0);
    const ref = turn(s).coachMessageRef!;
    assert.ok(ref);
    s = run(s, { type: "STOP", now: T0 + 500 });
    s = run(s, { type: "RETRY", clientId: CID2, now: T0 + 1_000, target: { turnId: turn(s).id } });
    assert.deepEqual(s.request, { seq: 2, type: "retry", clientId: CID2, ref });
    assert.equal(s.active, CID2);
    s = play(s, { kind: "answer", key: "why_marked" }, CID2);
    assert.equal(s.phase, "answered");
  });

  it("M4 (round 9 item J): Stop before meta → Try again re-sends the stopped question's own clientId (never counted twice)", () => {
    let s = run(init(), ask("Why was 19.Qd2 a miss?"), { type: "STOP", now: T0 });
    assert.equal(turn(s).coachMessageRef, null);
    const stoppedId = turn(s).clientId;
    s = run(s, { type: "RETRY", clientId: CID2, now: T0 + 1_000, target: { turnId: turn(s).id } });
    assert.equal(s.request?.type, "ask");
    assert.equal(s.request?.clientId, stoppedId, "the same clientId: the server answers it in place or replays it");
    assert.equal(s.request?.type === "ask" ? s.request.body.clientId : null, stoppedId);
    assert.equal(s.request?.type === "ask" ? s.request.body.question : null, "Why was 19.Qd2 a miss?");
    assert.equal(s.entries.length, 1, "the same bubble is re-answered");
    assert.equal(turn(s).showQuestion, true);
    // Frames of the re-sent request reach the bubble.
    assert.equal(s.active, stoppedId);
    s = play(s, { kind: "answer", key: "why_marked" }, stoppedId);
    assert.equal(s.phase, "answered");
  });

  it("a failed send without a coach message (5xx/network) still resends the same clientId: the server dedupes", () => {
    let s = run(init(), ask("Why was 19.Qd2 a miss?"), { type: "HTTP_ERROR", clientId: CID, now: T0, error: { status: 503, code: "internal" } });
    assert.equal(turn(s).status, "failed");
    s = run(s, { type: "RETRY", clientId: CID2, now: T0, target: { turnId: turn(s).id } });
    assert.equal(s.request?.type, "ask");
    assert.equal(s.request?.clientId, CID, "same clientId: the server dedupes");
  });
});

describe("HTTP_ERROR (pre-stream JSON errors)", () => {
  const sent = () => run(init(), { type: "INPUT", text: "Is Rxf5 safe?" }, ask("Is Rxf5 safe?", { kind: "typed" }));

  it("429 rate_limited → burst countdown, input and chips disabled, the draft kept; TICK at zero returns to typing", () => {
    let s = run(sent(), { type: "HTTP_ERROR", clientId: CID, now: T0, error: { status: 429, code: "rate_limited", retryAfterSec: 30 } });
    assert.equal(s.phase, "ratelimit");
    assert.equal(s.entries.length, 0, "the refused question's bubble goes");
    assert.equal(s.draft, "Is Rxf5 safe?");
    assert.deepEqual(limitView(s, T0 + 10_400), { kind: "burst", seconds: 20 });
    assert.deepEqual(composerView(s), { inputDisabled: true, sendEnabled: false, mode: "send", placeholder: "wait" }, "a disabled box says why");
    assert.equal(chipsDisabled(s), true);
    assert.equal(boardMover(s), null);
    assert.equal(run(s, { type: "TICK", now: T0 + 29_999 }), s);
    s = run(s, { type: "TICK", now: T0 + 30_000 });
    assert.equal(s.phase, "typing");
    assert.equal(s.limit, null);
  });

  it("429 fair_use_limit → the pause until resetsAt; a context refetch showing the reset ends it early", () => {
    let s = run(sent(), {
      type: "HTTP_ERROR",
      clientId: CID,
      now: T0,
      error: { status: 429, code: "fair_use_limit", retryAfterSec: 30_600, details: { resetsAt: "2026-11-18T18:30:00.000Z", scope: "day" } },
    });
    assert.equal(s.phase, "ratelimit");
    assert.equal(composerView(s).placeholder, "paused", "a disabled box says why");
    assert.equal(footerLabel(s), "FAIR-USE PAUSE");
    assert.deepEqual(limitView(s, T0), { kind: "fair_use", scope: "day", resetsAt: "2026-11-18T18:30:00.000Z", msLeft: 30_600_000 });
    assert.equal(run(s, { type: "QUOTA", now: T0, quota: fixtureQuota("day") }).phase, "ratelimit", "still reached");
    s = run(s, { type: "QUOTA", now: T0, quota: fixtureQuota("ok") });
    assert.equal(s.phase, "typing");
    assert.equal(footerLabel(s), "ENGINE-CHECKED ANSWERS");
    const timed = run(sent(), { type: "HTTP_ERROR", clientId: CID, now: T0, error: { status: 429, code: "fair_use_limit", retryAfterSec: 60, details: {} } });
    assert.equal(run(timed, { type: "TICK", now: T0 + 60_000 }).phase, "typing", "no resetsAt: retryAfterSec");
  });

  it("402 → paywall (reason from the body), the question goes back into the input; Not now and the engine line", () => {
    let s = run(sent(), { type: "HTTP_ERROR", clientId: CID, now: T0, error: { status: 402, code: "subscription_required", reason: "trial_used" } });
    assert.equal(s.phase, "paywall");
    assert.deepEqual(s.paywall, { reason: "trial_used", trigger: "http_402", sheetOpen: true });
    assert.equal(footerLabel(s), "MEMBERSHIP ENDED");
    assert.deepEqual(composerView(s), { inputDisabled: true, sendEnabled: false, mode: "send", placeholder: "ended" });
    s = run(s, { type: "ENGINE_LINE", now: T0 });
    assert.equal(s.paywall?.sheetOpen, true, "the engine line keeps the sheet (Renew stays one tap away)");
    const note = s.entries.at(-1)!;
    assert.equal(note.type, "engine_note");
    assert.deepEqual(note.type === "engine_note" && note.engineLine.san, ["Rxf5", "Bh2+", "Kh1"]);
    assert.equal(run(s, { type: "ENGINE_LINE", now: T0 }).entries.length, s.entries.length, "a second tap adds nothing");
    s = run(s, { type: "DISMISS_SHEET" });
    assert.equal(s.paywall?.sheetOpen, false, "only Not now closes the sheet");
    assert.equal(s.phase, "paywall", "Not now: the input stays disabled");
    const pf = run(sent(), { type: "HTTP_ERROR", clientId: CID, now: T0, error: { status: 402, code: "payment_update_required" } });
    assert.equal(pf.paywall?.reason, "payment_failed");
    const unknown = run(sent(), { type: "HTTP_ERROR", clientId: CID, now: T0, error: { status: 402, code: "subscription_required", details: { reason: "paused" } } });
    assert.equal(unknown.paywall?.reason, "expired");
  });

  it("409 in_flight → resent with the SAME clientId while the other tab's answer streams; given up only after IN_FLIGHT_WAIT_MS (round 9 clean-up item 3)", () => {
    let s = run(sent(), { type: "HTTP_ERROR", clientId: CID, now: T0, error: { status: 409, code: "in_flight", retryAfterSec: 2 } });
    assert.equal(s.phase, "in_flight");
    assert.equal(boardState(s.phase), "ratelimit");
    assert.deepEqual(limitView(s, T0), { kind: "in_flight", seconds: 2 });
    const firstSeq = s.request!.seq;
    const started = turn(s).startedAt;
    s = run(s, { type: "TICK", now: T0 + 2_000 });
    assert.equal(s.phase, "sending");
    assert.equal(s.request?.seq, firstSeq + 1);
    assert.equal(s.request?.clientId, CID);
    assert.equal(turn(s).attempts, 2);
    // (A 45 s answer in the other tab: about 22 resends, every one with the same clientId and the note on screen.)
    let at = T0 + 2_000;
    for (let k = 0; k < 22; k++) {
      s = run(s, { type: "HTTP_ERROR", clientId: CID, now: at + 100, error: { status: 409, code: "in_flight", retryAfterSec: 2 } });
      assert.equal(s.phase, "in_flight", `resend ${k}`);
      assert.equal(s.limit?.kind === "in_flight" && s.limit.resend, true, `resend ${k}`);
      at += 2_100;
      s = run(s, { type: "TICK", now: at });
      assert.equal(s.phase, "sending");
      assert.equal(s.request?.clientId, CID);
    }
    assert.equal(turn(s).attempts, 24);
    // Past IN_FLIGHT_WAIT_MS from the first send: given up (the bubble goes, the draft returns).
    s = run(s, { type: "HTTP_ERROR", clientId: CID, now: started + IN_FLIGHT_WAIT_MS - 1_000, error: { status: 409, code: "in_flight", retryAfterSec: 2 } });
    assert.equal(s.phase, "in_flight");
    s = run(s, { type: "TICK", now: started + IN_FLIGHT_WAIT_MS + 1_100 });
    assert.equal(s.phase, "typing");
    assert.equal(s.entries.length, 0);
    assert.equal(s.draft, "Is Rxf5 safe?");
    // A resend that is answered: the normal path.
    let ok = run(sent(), { type: "HTTP_ERROR", clientId: CID, now: T0, error: { status: 409, code: "in_flight", retryAfterSec: 2 } }, { type: "TICK", now: T0 + 2_000 });
    ok = play(ok, { kind: "answer", key: "plan" });
    assert.equal(ok.phase, "answered");
  });

  it("409 analysis_not_done → not_ready; ANALYSIS_PROGRESS and ANALYSIS_DONE bring it back", () => {
    let s = run(sent(), { type: "HTTP_ERROR", clientId: CID, now: T0, error: { status: 409, code: "conflict", details: { reason: "analysis_not_done" } } });
    assert.equal(s.phase, "not_ready");
    assert.equal(composerView(s).inputDisabled, true);
    s = run(s, { type: "ANALYSIS_PROGRESS", pct: 63.6 });
    assert.equal(s.analysis.pct, 64);
    s = run(s, { type: "ANALYSIS_DONE" });
    assert.equal(s.phase, "typing");
    assert.equal(s.analysis.status, "done");
    assert.equal(run(init(), { type: "ANALYSIS_DONE" }).phase, "suggested");
  });

  it("409 already_completed on a retry → stream_error the hook recovers from CO-5", () => {
    let s = play(run(init(), ask("Why was 19.Qd2 a miss?")), { kind: "error", code: "internal" });
    s = run(s, { type: "RETRY", clientId: CID2, now: T0, target: { turnId: turn(s).id } }, { type: "HTTP_ERROR", clientId: CID2, now: T0, error: { status: 409, code: "conflict", details: { reason: "already_completed" } } });
    assert.equal(s.phase, "stream_error");
    assert.equal(needsRecovery(s), turn(s).coachMessageRef);
  });

  it("422 illegal_moves → a notice and no marker; 404 → gone; 401 → the draft kept for after sign-in", () => {
    const w = run(init(), ask("What if Nd5?", { kind: "whatif", whatIfUci: "c3d5" }), { type: "HTTP_ERROR", clientId: CID, now: T0, error: { status: 422, code: "illegal_moves" } });
    assert.equal(w.notice, "illegal_move");
    assert.equal(w.whatIf, null);
    assert.equal(w.phase, "suggested");
    assert.equal(run(w, { type: "CLEAR_NOTICE" }).notice, null);
    assert.equal(run(sent(), { type: "HTTP_ERROR", clientId: CID, now: T0, error: { status: 404, code: "not_found" } }).notice, "gone");
    const u = run(sent(), { type: "HTTP_ERROR", clientId: CID, now: T0, error: { status: 401, code: "unauthorized" } });
    assert.equal(u.phase, "typing");
    assert.equal(u.draft, "Is Rxf5 safe?");
  });

  it("403 ai_permission_required → the question is held and back in the input; answered, it goes out once more", () => {
    const denied = { status: 403, code: "forbidden", details: { reason: "ai_permission_required", version: 1 } };
    const s = run(sent(), { type: "HTTP_ERROR", clientId: CID, now: T0, error: denied });
    assert.equal(s.phase, "typing");
    assert.equal(s.draft, "Is Rxf5 safe?");
    assert.equal(s.entries.length, 0, "no failed answer on screen");
    assert.ok(s.held?.type === "ask" && s.held.ask.question === "Is Rxf5 safe?");
    // "Allow": CLEAR_HELD, then the held question with a new clientId (useCoachStream sendHeld).
    const again = run(s, { type: "CLEAR_HELD" }, { type: "ASK", clientId: CID2, now: T0, ask: s.held.ask });
    assert.equal(again.held, null);
    assert.equal(again.phase, "sending");
    assert.ok(again.request?.type === "ask" && again.request.clientId === CID2 && again.request.body.question === "Is Rxf5 safe?");
    // "Not Now": nothing is sent and the question stays in the input.
    const no = run(s, { type: "CLEAR_HELD" });
    assert.deepEqual([no.held, no.phase, no.draft], [null, "typing", "Is Rxf5 safe?"]);

    const w = run(init(), ask("What if Nd5?", { kind: "whatif", whatIfUci: "c3d5" }), { type: "HTTP_ERROR", clientId: CID, now: T0, error: denied });
    assert.ok(w.held?.type === "ask" && w.held.ask.whatIfUci === "c3d5" && w.held.ask.kind === "whatif", "a what-if keeps its move");
    const retry = run(init(), { type: "RETRY", clientId: CID, now: T0, target: { ref: "m1", kind: "typed", question: "Q" } }, { type: "HTTP_ERROR", clientId: CID, now: T0, error: denied });
    assert.deepEqual(retry.held, { type: "retry", ref: "m1", kind: "typed", question: "Q" });
  });

  it("any other 403 is a failed answer, as before", () => {
    const s = run(sent(), { type: "HTTP_ERROR", clientId: CID, now: T0, error: { status: 403, code: "forbidden" } });
    assert.equal(s.phase, "stream_error");
    assert.equal(s.held, null);
  });

  it("5xx or network (after the hook's one retry) → stream_error with Try again; aborted is ignored", () => {
    const s = run(sent(), { type: "HTTP_ERROR", clientId: CID, now: T0, error: { status: 503, code: "unavailable" } });
    assert.equal(s.phase, "stream_error");
    assert.deepEqual(turn(s).error, { code: "http", retryable: true });
    assert.equal(turn(s).showQuestion, true, "the question stays");
    const n = run(sent(), { type: "HTTP_ERROR", clientId: CID, now: T0, error: { status: 0, code: "network" } });
    assert.deepEqual(turn(n).error, { code: "network", retryable: true });
    const before = sent();
    assert.equal(run(before, { type: "HTTP_ERROR", clientId: CID, now: T0, error: { status: 0, code: "aborted" } }), before);
  });
});

describe("QUOTA", () => {
  it("the stream's quota frame patches the quota; the answer that used the last question ends in the fair-use pause", () => {
    let s = play(run(init(), ask("Why was 19.Qd2 a miss?")), { kind: "answer", key: "why_marked", quota: "low" });
    assert.equal(s.quota?.label, "3 LEFT TODAY");
    assert.equal(footerLabel(s), "3 LEFT TODAY");
    s = play(run(s, ask("What’s the plan here?", {}, CID2)), { kind: "answer", key: "plan", quota: "day" }, CID2);
    assert.equal(turn(s).status, "complete", "the answer itself is shown in full");
    assert.equal(s.phase, "ratelimit");
    assert.equal(s.limit?.kind, "fair_use");
  });

  it("a quota frame of another request is ignored; a context refetch (no clientId) applies", () => {
    const s = run(init(), ask("What’s the plan here?"));
    assert.equal(run(s, { type: "QUOTA", clientId: CID2, now: T0, quota: fixtureQuota("low") }), s);
    assert.equal(run(s, { type: "QUOTA", now: T0, quota: fixtureQuota("low") }).quota?.state, "low");
  });
});

describe("ONLINE", () => {
  it("offline from an idle phase and back; offline during a stream waits for the stream to end", () => {
    let s = run(init(), { type: "ONLINE", online: false });
    assert.equal(s.phase, "offline");
    assert.deepEqual(composerView(s), { inputDisabled: true, sendEnabled: false, mode: "send", placeholder: "offline" });
    assert.equal(boardMover(s), null);
    assert.equal(run(s, ask("What’s the plan here?")), s, "no asks offline");
    s = run(s, { type: "INPUT", text: "drafting offline" }, { type: "ONLINE", online: true });
    assert.equal(s.phase, "typing", "the draft written offline decides the phase");
    const answered = run(play(run(init(), ask("What’s the plan here?")), { kind: "answer", key: "plan" }), { type: "ONLINE", online: false }, { type: "ONLINE", online: true });
    assert.equal(answered.phase, "answered");
    let busy = run(init(), ask("Why was 19.Qd2 a miss?"), { type: "ONLINE", online: false });
    assert.equal(busy.phase, "sending");
    busy = run(busy, { type: "STREAM_ERROR", clientId: CID, now: T0, code: "network", retryable: true });
    assert.equal(busy.phase, "offline");
    assert.equal(needsRecovery(busy), null, "recover only once online");
    busy = run(busy, { type: "ONLINE", online: true });
    assert.equal(busy.phase, "stream_error");
    assert.equal(run(busy, { type: "ONLINE", online: true }), busy);
  });

  it("offline during the burst pause: the countdown ends into offline", () => {
    const s = run(
      init(),
      ask("What’s the plan here?"),
      { type: "HTTP_ERROR", clientId: CID, now: T0, error: { status: 429, code: "rate_limited", retryAfterSec: 5 } },
      { type: "ONLINE", online: false },
    );
    assert.equal(s.phase, "ratelimit");
    assert.equal(run(s, { type: "TICK", now: T0 + 5_000 }).phase, "offline");
  });
});

describe("ENTITLEMENT", () => {
  it("entitlement:changed (not entitled) mid-stream → paywall, the answer stops where it is", () => {
    let s = run(init(), ask("Why was 19.Qd2 a miss?"), ...streamActions(fixtureFrames({ kind: "answer", key: "why_marked" }).slice(0, 4)));
    s = run(s, { type: "ENTITLEMENT", now: T0, entitled: false, reason: "expired" });
    assert.equal(s.phase, "paywall");
    assert.deepEqual(s.paywall, { reason: "expired", trigger: "entitlement_event", sheetOpen: true });
    assert.equal(turn(s).status, "stopped");
    assert.equal(turn(s).sentences.length, 2);
    assert.equal(s.active, null);
    assert.equal(boardState(s.phase), "paywall");
    // Renewed in another tab.
    s = run(s, { type: "ENTITLEMENT", now: T0, entitled: true });
    assert.equal(s.phase, "suggested");
    assert.equal(s.paywall, null);
    const idle = init();
    assert.equal(run(idle, { type: "ENTITLEMENT", now: T0, entitled: true }), idle);
  });
});

describe("board, history and reset", () => {
  it("SHOW_ON_BOARD toggles one answer's annotation; CLEAR_WHATIF goes back to the position", () => {
    const ann = g01Annotation("why_marked");
    let s = run(init(), { type: "SHOW_ON_BOARD", key: "a", annotation: ann });
    assert.deepEqual(s.shown, { key: "a", annotation: ann });
    s = run(s, { type: "SHOW_ON_BOARD", key: "a", annotation: ann });
    assert.equal(s.shown, null);
    s = run(s, { type: "SHOW_ON_BOARD", key: "b", annotation: null });
    assert.equal(s.shown, null);
    const w = run(init(), ask("What if Nd5?", { kind: "whatif", whatIfUci: "c3d5" }));
    assert.equal(run(w, { type: "CLEAR_WHATIF" }).whatIf, null);
    const plain = init();
    assert.equal(run(plain, { type: "CLEAR_WHATIF" }), plain);
  });

  it("Try again on a cached history message: a coach-only turn that hides the cached one", () => {
    const history = fixtureContext({ history: 1 }).messages;
    const failed = { ...history[1]!, status: "failed" as const };
    let s = init({ threadRef: G01_THREAD_REF });
    s = run(s, { type: "RETRY", clientId: CID, now: T0, target: { ref: failed.ref, kind: failed.kind, question: history[0]!.text! } });
    assert.equal(turn(s).showQuestion, false);
    assert.deepEqual(s.request, { seq: 1, type: "retry", clientId: CID, ref: failed.ref });
    s = play(s, { kind: "answer", key: "why_marked" });
    const refs = liveRefs(s);
    assert.ok(refs.has(failed.ref));
    assert.ok(refs.has(turn(s).coachMessageRef!));
    assert.equal(run(s, { type: "RETRY", clientId: CID2, now: T0, target: { turnId: "nope" } }), s);
    assert.equal(run(s, { type: "RETRY", clientId: CID2, now: T0, target: { turnId: turn(s).id } }), s, "a complete answer is not retried");
  });

  it("RESET re-initialises for a new ply", () => {
    const s = play(run(init(), ask("Why was 19.Qd2 a miss?")), { kind: "answer", key: "why_marked" });
    const r = run(s, { type: "RESET", init: { scope: "game", gameRef: G01_GAME_REF, threadRef: G01_THREAD_REF, plyView: g01PlyView({ ply: 40 }), analysisStatus: "done", quota: fixtureQuota("ok"), explain: false, online: true } });
    assert.equal(r.entries.length, 0);
    assert.equal(r.ply, 40);
    assert.equal(r.threadRef, G01_THREAD_REF);
  });
});

describe("helpers", () => {
  it("sanitizeQuestion strips controls and bidi overrides, folds line breaks, trims and caps at 500", () => {
    assert.equal(sanitizeQuestion("  Why\u0000 was\n19.Qd2\ta miss?\u202E  "), "Why was 19.Qd2 a miss?");
    assert.equal(sanitizeQuestion("x".repeat(700)).length, 500);
    assert.equal(sanitizeQuestion("\u0007\u0008"), "");
  });

  it("D4: a typed question over 500 characters is never sent cut: Send disabled (Send and Enter are the composer's), the draft kept", () => {
    assert.equal(questionOver("x".repeat(500)), 0);
    assert.equal(questionOver("x".repeat(520)), 20);
    assert.equal(questionOver(` ${"x".repeat(500)}\n\n`), 0, "counted as sent: trimmed, line breaks folded");
    const long = "y".repeat(520);
    let s = run(init(), { type: "INPUT", text: long });
    assert.equal(composerView(s).sendEnabled, false);
    assert.equal(s.phase, "typing");
    assert.equal(s.draft, long, "nothing cut");
    s = run(s, { type: "INPUT", text: long.slice(0, 500) });
    assert.equal(composerView(s).sendEnabled, true);
  });

  it("boardState covers every phase in the §4.2.3 table", () => {
    assert.deepEqual(
      (["loading", "not_ready", "suggested", "explain", "typing", "sending", "thinking", "engine", "streaming", "retracting", "answered", "stopped", "fallback", "stream_error", "ratelimit", "in_flight", "paywall", "offline"] as const).map(boardState),
      ["suggested", "suggested", "suggested", "explain", "typing", "streaming", "streaming", "streaming", "streaming", "streaming", "suggested", "suggested", "error", "error", "ratelimit", "ratelimit", "paywall", "suggested"],
    );
  });
});

describe("round 10 item 11: one gesture, one question", () => {
  it("a board what-if sends exactly one request whose clientId is the turn's; a second gesture while it is answered sends nothing; an in_flight resend keeps the clientId", () => {
    let s = run(init(), ask("What if 19.h3?", { kind: "whatif", whatIfUci: "h2h3" }));
    assert.equal(s.request?.type, "ask");
    assert.equal(s.request?.clientId, CID);
    assert.equal(turn(s).clientId, CID);
    const seq = s.request!.seq;
    // The same move dragged again (or the board echoing it) while the first is being answered: nothing more is sent.
    s = run(s, ask("What if 19.h3?", { kind: "whatif", whatIfUci: "h2h3" }, CID2));
    assert.equal(s.request?.seq, seq);
    assert.equal(s.entries.filter((e) => e.type === "turn").length, 1);
    // 409 in_flight, then the resend: the same request (same clientId), a new seq.
    s = run(s, { type: "HTTP_ERROR", clientId: CID, now: T0, error: { status: 409, code: "in_flight", retryAfterSec: 2 } }, { type: "TICK", now: T0 + 2_100 });
    assert.equal(s.request?.clientId, CID);
    assert.equal(s.request?.type === "ask" ? s.request.body.clientId : null, CID);
    assert.ok(s.request!.seq > seq);
  });
});
