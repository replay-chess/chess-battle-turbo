// The coach screen's parts rendered to HTML (phase-07 plan §4.2.2, §4.2.3, §4.2.8): the copy of every note, the labels,
// the answer actions per status, the composer's modes and the paywall sheet, on G-01 fixture data. The layout
// (one viewport, devices, zoom) is checked in a browser on /dev/ui/coach (build/phase7/f2/shots.mjs, the QA stage's
// e2e/devices/coach/coach-layout.spec.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, describe, it } from "node:test";
import * as React from "react";
import { createElement, createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { COACH_LIMITS } from "@repo/contracts/limits";
import { fairUseNote } from "@/lib/coach/copy";
import { initCoach, coachReducer, type CoachState } from "./coachMachine";
import type { BubbleActions } from "./CoachBubble";
import type { CoachPanelProps } from "./CoachPanel";
import { FIXTURE_NOW, fixtureContext, fixtureFallback, fixtureMessages, fixtureQuota, G01_ENGINE_LINE, g01PlyView, G01_GAME_REF } from "./fixtures";

// The components (and RenewSheet's module-level icons) compile to classic React.createElement under tsx.
(globalThis as unknown as { React: typeof React }).React = React;
let bubble: typeof import("./CoachBubble");
let composer: typeof import("./CoachComposer");
let limitNote: typeof import("./CoachLimitNote");
let panelMod: typeof import("./CoachPanel");
let explainMod: typeof import("./ExplainCard");
let chips: typeof import("./SuggestedQuestions");
before(async () => {
  [bubble, composer, limitNote, panelMod, explainMod, chips] = await Promise.all([
    import("./CoachBubble"),
    import("./CoachComposer"),
    import("./CoachLimitNote"),
    import("./CoachPanel"),
    import("./ExplainCard"),
    import("./SuggestedQuestions"),
  ]);
});

const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el);
const text = (markup: string) => markup.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");

const NO_ACTIONS: BubbleActions = {
  canRetry: true,
  onRetry: () => undefined,
  shown: false,
  onShow: () => undefined,
  listening: null,
  onListen: () => undefined,
  onCopy: () => undefined,
  onReport: null,
};

describe("labels", () => {
  it("the context and sheet labels of §4.2.8 (the design's '60% sheet' note is not shipped)", () => {
    const view = g01PlyView();
    assert.equal(panelMod.contextLabel("game", view, "tal_fan_77"), "Position after 18…Bg3 · your game vs tal_fan_77");
    assert.equal(panelMod.sheetLabel("game", view, "tal_fan_77"), "After 18…Bg3 · vs tal_fan_77");
    assert.equal(panelMod.contextLabel("general", view, null), panelMod.GENERAL_LABEL);
    assert.equal(panelMod.sheetLabel("general", null, null), panelMod.GENERAL_LABEL);
  });

  it("m6: a game thread without a position (not ready) keeps the game subtitle, never the general one", () => {
    assert.equal(panelMod.contextLabel("game", null, "tal_fan_77"), "Your game vs tal_fan_77");
    assert.equal(panelMod.sheetLabel("game", null, "tal_fan_77"), "Your game vs tal_fan_77");
    assert.equal(panelMod.contextLabel("game", null, null), "Your game");
    assert.notEqual(panelMod.contextLabel("game", null, "tal_fan_77"), panelMod.GENERAL_LABEL);
  });

  it("the explain card names the numbered move once and the badge's key", () => {
    const view = g01PlyView({ explain: true });
    const out = text(html(createElement(explainMod.ExplainCard, { explain: view.explain!, disabled: false, onExplain: () => undefined })));
    assert.match(out, /Explain this move/);
    assert.match(out, /19\.Qd2 · Miss · from your review/);
    assert.match(out, /Explain 19\.Qd2$/);
    assert.doesNotMatch(out, /19\.19/);
    assert.equal(explainMod.judgementKey("MISS"), "miss");
    assert.equal(explainMod.judgementKey("nonsense"), null);
  });
});

describe("lineText", () => {
  it("equals @repo/chess-analysis engineLineText, White and Black to move", async () => {
    const { engineLineText } = await import("@repo/chess-analysis/coach/engine-line");
    const { lineText } = await import("./EngineLineNote");
    assert.equal(lineText(G01_ENGINE_LINE), engineLineText(G01_ENGINE_LINE));
    const black = { ...G01_ENGINE_LINE, sideToMove: "b" as const, san: ["Bh7", "Rf3", "Qd6", "Rh3"] };
    assert.equal(lineText(black), engineLineText(black));
    assert.match(lineText(black), /^19…Bh7 20\.Rf3 Qd6 21\.Rh3 /);
  });
});

describe("CoachLimitNote", () => {
  it("burst: the board's copy with a non-live timer", () => {
    const out = html(createElement(limitNote.CoachLimitNote, { view: { kind: "burst", seconds: 30 }, period: "month", timeZone: "Asia/Kolkata" }));
    assert.equal(text(out), "Too many questions at once. Try again in 30 s.");
    assert.match(out, /role="timer" aria-live="off"/);
    assert.match(out, /role="status"/);
    assert.equal(text(html(createElement(limitNote.CoachLimitNote, { view: { kind: "burst", seconds: 0 }, period: "month", timeZone: null }))), "You can ask again.");
  });

  it("fair use: the copy for each scope and period from COACH_LIMITS, and the link to /help#fair-use", () => {
    for (const [scope, period] of [["day", "month"], ["month", "month"], ["cost", "month"], ["day", "trial"], ["trial", "trial"]] as const) {
      const resetsAt = "2026-12-01T00:00:00.000Z";
      const out = html(createElement(limitNote.CoachLimitNote, { view: { kind: "fair_use", scope, resetsAt, msLeft: 1 }, period, timeZone: "Asia/Kolkata" }));
      assert.ok(text(out).startsWith(fairUseNote({ scope, period, resetsAt, timeZone: "Asia/Kolkata", limits: COACH_LIMITS })), `${scope}/${period}`);
      assert.match(out, /href="\/help#fair-use"/);
    }
  });

  it("in flight", () => {
    assert.equal(text(html(createElement(limitNote.CoachLimitNote, { view: { kind: "in_flight", seconds: 2 }, period: "month", timeZone: null }))), "Still answering your last question in another tab.");
  });
});

describe("CoachBubble", () => {
  const messages = fixtureMessages(1, FIXTURE_NOW);
  const answer = messages[1]!;

  it("a complete verified answer: the sentences, VERIFIED, Show on board, Copy; Listen only when offered", () => {
    const out = html(createElement(bubble.CoachBubble, { view: bubble.bubbleOfMessage(answer), engineLine: G01_ENGINE_LINE, actions: NO_ACTIONS }));
    assert.match(out, /data-status="complete"/);
    assert.match(text(out), /VERIFIED/);
    assert.match(out, /Show on board/);
    assert.match(out, /aria-label="Copy answer"/);
    assert.doesNotMatch(out, /Listen/);
    assert.doesNotMatch(out, /More actions/, "no report menu without the feedback flag");
    const withVoice = html(createElement(bubble.CoachBubble, { view: bubble.bubbleOfMessage(answer), engineLine: G01_ENGINE_LINE, actions: { ...NO_ACTIONS, listening: false, onReport: () => undefined } }));
    assert.match(withVoice, /Listen/);
    // The ⋯ menu is a lazy chunk (§9.1 budget): its slot holds a placeholder until it loads.
    assert.match(withVoice, /<span class="inline-block size-9" aria-hidden="true"><\/span><\/div>/);
    for (const s of answer.sentences) assert.ok(text(out).includes(s.t), s.t);
  });

  it("SAN is set in mono, marked translate=no, and is an engine-checked chip with the T2 tooltip", () => {
    const out = html(createElement(bubble.CoachBubble, { view: bubble.bubbleOfMessage(answer), engineLine: null, actions: NO_ACTIONS }));
    assert.match(out, /<span class="font-mono" translate="no" data-checked="" data-source="engine" title="Checked: legal here, from the engine’s line">Rxf5<\/span>/);
    // FIX-3 S2: a stored answer without the server's checks (a row written before FIX-3) marks nothing as checked.
    const bare = { ...answer, sentences: answer.sentences.map((s) => ({ t: s.t, v: s.v })) };
    const unmarked = html(createElement(bubble.CoachBubble, { view: bubble.bubbleOfMessage(bare), engineLine: null, actions: NO_ACTIONS }));
    assert.doesNotMatch(unmarked, /data-checked/);
    assert.match(unmarked, /<span class="font-mono" translate="no">Rxf5<\/span>/);
  });

  it("a fallback: the first line in bold, the reason line under it, Try again, no VERIFIED", () => {
    const m = { ...answer, status: "fallback" as const, sentences: [], verified: false, fallback: fixtureFallback("upstream") };
    const out = html(createElement(bubble.CoachBubble, { view: bubble.bubbleOfMessage(m), engineLine: G01_ENGINE_LINE, actions: NO_ACTIONS }));
    assert.match(out, /<strong class="font-medium">I’m not certain about this one. <\/strong>/);
    assert.match(text(out), /The coach is offline right now, so this answer isn’t verified\./);
    assert.match(out, /Try again/);
    assert.doesNotMatch(text(out), /VERIFIED/);
    const [first, reason] = bubble.fallbackLines(fixtureFallback("engine_unavailable").text);
    assert.match(first, /\(\+[\d.]+\)\.$/);
    assert.equal(reason, "The engine couldn’t check Nd5 just now. Try again in a minute.");
  });

  it("a dropped stream: 'Connection lost' when sentences arrived, otherwise 'couldn't answer', each with the stored line", () => {
    const failed = { ...answer, status: "failed" as const, verified: false };
    const out = text(html(createElement(bubble.CoachBubble, { view: bubble.bubbleOfMessage(failed), engineLine: G01_ENGINE_LINE, actions: NO_ACTIONS })));
    assert.match(out, /Connection lost\. The part above was checked\. Here is the engine’s best line instead: 19\.Rxf5/);
    const empty = { ...failed, sentences: [] };
    assert.match(text(html(createElement(bubble.CoachBubble, { view: bubble.bubbleOfMessage(empty), engineLine: G01_ENGINE_LINE, actions: NO_ACTIONS }))), /^CThe coach couldn’t answer\. Here is the engine’s best line instead: 19\.Rxf5/);
  });

  it("a replayed answer (meta.replay) carries data-replay and the 'Same answer as before' caption; a fresh one and a cached message do not", () => {
    const st = initCoach({ scope: "game", gameRef: G01_GAME_REF, threadRef: null, plyView: g01PlyView(), analysisStatus: "done", quota: fixtureQuota("ok"), explain: false, online: true, now: FIXTURE_NOW });
    const asked = coachReducer(st, { type: "ASK", clientId: "6f1c2b8e-7a3d-4c55-9e10-2b3c4d5e6f70", now: FIXTURE_NOW, ask: { kind: "chip", chipKey: "plan", question: "What’s the plan here?" } });
    const meta = (replay: boolean) =>
      coachReducer(asked, {
        type: "META",
        clientId: "6f1c2b8e-7a3d-4c55-9e10-2b3c4d5e6f70",
        frame: { threadRef: answer.ref, userMessageRef: messages[0]!.ref, coachMessageRef: answer.ref, model: replay ? "stored" : "llm", replay },
      });
    const withText = (s: CoachState) =>
      coachReducer(s, { type: "SENTENCE", clientId: "6f1c2b8e-7a3d-4c55-9e10-2b3c4d5e6f70", now: FIXTURE_NOW, frame: { i: 0, text: "Rxf5 wins a pawn.", verified: true, checks: [] } });
    const turnOf = (s: CoachState) => s.entries[0] as Parameters<typeof bubble.bubbleOfTurn>[0];
    const replayed = html(createElement(bubble.CoachBubble, { view: bubble.bubbleOfTurn(turnOf(withText(meta(true)))), engineLine: null, actions: NO_ACTIONS }));
    assert.match(replayed, /data-testid="coach-bubble"[^>]*data-replay=""/);
    assert.match(replayed, /data-testid="coach-replay-caption">Same answer as before</);
    const fresh = html(createElement(bubble.CoachBubble, { view: bubble.bubbleOfTurn(turnOf(withText(meta(false)))), engineLine: null, actions: NO_ACTIONS }));
    assert.doesNotMatch(fresh, /data-replay/);
    assert.doesNotMatch(html(createElement(bubble.CoachBubble, { view: bubble.bubbleOfMessage(answer), engineLine: null, actions: NO_ACTIONS })), /data-replay/);
    // (Round 9 item L: the caption is an element, styled by coach.css `.co-coach__replay`.)
    assert.doesNotMatch(fresh, /coach-replay-caption/);
    const css = readFileSync(new URL("./coach.css", import.meta.url), "utf8");
    assert.match(css, /\.co-coach__replay \{/);
  });

  it("round 11 (judge 13): a stored fallback or stopped answer the server says it cannot answer again shows no Try again", () => {
    const fallback = { ...answer, status: "fallback" as const, sentences: [], verified: false, fallback: fixtureFallback("upstream"), retryable: false };
    const fb = html(createElement(bubble.CoachBubble, { view: bubble.bubbleOfMessage(fallback), engineLine: G01_ENGINE_LINE, actions: NO_ACTIONS }));
    assert.match(text(fb), /I’m not certain about this one\./);
    assert.doesNotMatch(fb, /data-testid="coach-try-again"/);
    const stopped = { ...answer, status: "aborted" as const, verified: false, sentences: answer.sentences.slice(0, 2), retryable: false };
    const st = html(createElement(bubble.CoachBubble, { view: bubble.bubbleOfMessage(stopped), engineLine: G01_ENGINE_LINE, actions: NO_ACTIONS }));
    assert.match(st, /data-testid="coach-stopped">Stopped</);
    assert.doesNotMatch(st, /data-testid="coach-try-again"/);
    const failed = { ...answer, status: "failed" as const, verified: false, retryable: false };
    assert.doesNotMatch(html(createElement(bubble.CoachBubble, { view: bubble.bubbleOfMessage(failed), engineLine: G01_ENGINE_LINE, actions: NO_ACTIONS })), /data-testid="coach-try-again"/);
    // The server says it can (or an older payload says nothing): the button is there.
    for (const retryable of [true, undefined]) {
      const m = { ...fallback, retryable };
      assert.match(html(createElement(bubble.CoachBubble, { view: bubble.bubbleOfMessage(m), engineLine: G01_ENGINE_LINE, actions: NO_ACTIONS })), /data-testid="coach-try-again"/);
    }
  });

  it("a stopped answer: the sentences shown, the Stopped caption instead of VERIFIED, Try again", () => {
    const stopped = { ...answer, status: "aborted" as const, verified: false, sentences: answer.sentences.slice(0, 2) };
    const out = html(createElement(bubble.CoachBubble, { view: bubble.bubbleOfMessage(stopped), engineLine: G01_ENGINE_LINE, actions: NO_ACTIONS }));
    assert.match(out, /data-testid="coach-stopped">Stopped</);
    assert.doesNotMatch(text(out), /VERIFIED/);
    assert.match(out, /Try again/);
  });
});

describe("CoachReportMenu", () => {
  it("the ⋯ trigger, closed popover, reason labels exported", async () => {
    const m = await import("./CoachReportMenu");
    const out = html(createElement(m.CoachReportMenu, { onReport: () => undefined }));
    assert.match(out, /aria-label="More actions"/);
    assert.deepEqual(m.REPORT_REASONS.map((r) => r.label), ["Wrong move", "Wrong evaluation", "Unclear", "Other"]);
    assert.equal(m.REPORT_NOTE_MAX, 300);
  });
});

describe("CoachComposer and chips", () => {
  const base = {
    value: "",
    scope: "game" as const,
    inputDisabled: false,
    sendEnabled: false,
    mode: "send" as const,
    placeholder: "ask" as const,
    inputRef: createRef<HTMLTextAreaElement>(),
    onChange: () => undefined,
    onSubmit: () => undefined,
    onStop: () => undefined,
    onRecall: () => null,
  };

  it("the hidden label, the 500 cap, Send ↔ Stop, the placeholders", () => {
    const out = html(createElement(composer.CoachComposer, base));
    assert.match(out, /<label for="coach-q" class="co-vh">Your question<\/label>/);
    // D4: no maxLength (a paste over 500 is never cut); the counter and the disabled Send say why.
    assert.doesNotMatch(out, /maxLength/i);
    assert.match(out, /placeholder="Ask about this position"/);
    assert.match(out, /aria-label="Send question"[^>]*disabled=""|disabled=""[^>]*aria-label="Send question"/);
    assert.match(html(createElement(composer.CoachComposer, { ...base, mode: "stop" })), /aria-label="Stop answer"/);
    assert.match(html(createElement(composer.CoachComposer, { ...base, placeholder: "offline", inputDisabled: true })), /placeholder="Needs a connection"/);
    assert.match(html(createElement(composer.CoachComposer, { ...base, placeholder: "ended", inputDisabled: true })), /placeholder="Membership ended"/);
    assert.match(html(createElement(composer.CoachComposer, { ...base, scope: "general" })), /placeholder="Ask about your games"/);
  });

  it("D4: the counter from 450, red from 500 (the full length shown, never cut), and aria-invalid over it", () => {
    assert.equal(html(createElement(composer.ComposerCounter, { length: 449 })), "");
    assert.match(html(createElement(composer.ComposerCounter, { length: 452 })), />452 \/ 500</);
    assert.match(html(createElement(composer.ComposerCounter, { length: 500 })), /data-over=""/);
    const over = html(createElement(composer.ComposerCounter, { length: 520 }));
    assert.match(over, /data-over=""/);
    assert.match(over, />520 \/ 500</);
    assert.match(html(createElement(composer.CoachComposer, { ...base, value: "z".repeat(520) })), /aria-invalid="true"/);
  });

  it("m4: a one-line textarea (Shift+Enter adds a line) with the 500 cap", () => {
    const out = html(createElement(composer.CoachComposer, base));
    assert.match(out, /<textarea[^>]*id="coach-q"/);
    assert.doesNotMatch(out, /<input/);
  });

  it("m4: Enter sends once; Shift+Enter is a new line; Enter never stops or adds a line; ↑ recalls in an empty box; IME is left alone", () => {
    const k = composer.composerKey;
    const ev = (key: string, shiftKey = false, isComposing = false) => ({ key, shiftKey, isComposing });
    assert.equal(k(ev("Enter"), "Is Rxf5 safe?", true), "send");
    assert.equal(k(ev("Enter", true), "Is Rxf5 safe?", true), null, "Shift+Enter: the textarea's own new line");
    assert.equal(k(ev("Enter"), "Is Rxf5 safe?", false), "block", "busy or empty: nothing is sent, no line is added, no Stop");
    assert.equal(k(ev("Enter"), "", false), "block");
    assert.equal(k(ev("Enter", false, true), "Is Rxf5 safe?", true), null, "Enter that commits an IME composition");
    assert.equal(k(ev("ArrowUp"), "", true), "recall");
    assert.equal(k(ev("ArrowUp"), "line one\nline two", true), null, "↑ moves the caret in a non-empty box");
    assert.equal(k(ev("a"), "", true), null);
    assert.equal(k(ev("Escape"), "x", true), null, "Esc stays with useCoachKeys (Stop / blur / Back)");
  });

  it("the counter shows from 450 characters", () => {
    assert.equal(html(createElement(composer.ComposerCounter, { length: 449 })), "");
    assert.equal(text(html(createElement(composer.ComposerCounter, { length: 452 }))), "452 / 500");
  });

  it("chips are action buttons (no toggle state) in a labelled group; rows on the phone starter", () => {
    const suggestions = g01PlyView({ legend: true }).suggestions;
    const out = html(createElement(chips.SuggestedQuestions, { suggestions, disabled: false, onPick: () => undefined }));
    assert.match(out, /role="group" aria-label="Suggested questions"/);
    assert.doesNotMatch(out, /aria-pressed/);
    // m3: the move is a mono span glued to its question mark (no text node, no space between them).
    assert.match(out, />What if <span class="font-mono" translate="no">Nd5<\/span>\?</);
    assert.equal((out.match(/<button/g) ?? []).length, 4);
    assert.match(html(createElement(chips.SuggestedQuestions, { suggestions, disabled: true, onPick: () => undefined })), /tabindex="0"/);
    assert.match(html(createElement(chips.SuggestedQuestions, { suggestions, disabled: false, onPick: () => undefined, layout: "rows" })), /Suggested questions<\/span>/);
  });
});

describe("CoachPanel", () => {
  function panel(state: CoachState, extra: Partial<CoachPanelProps> = {}): string {
    const plyView = g01PlyView({ legend: true });
    const props: CoachPanelProps = {
      scope: "game",
      plyView,
      state,
      history: [],
      hasOlder: false,
      loadingOlder: false,
      loadOlder: () => undefined,
      canAsk: true,
      onPick: () => undefined,
      onExplain: () => undefined,
      actionsFor: () => NO_ACTIONS,
      onRetryAnalysis: null,
      retryingAnalysis: false,
      backHref: `/review/${G01_GAME_REF}?ply=36`,
      contextLabel: panelMod.contextLabel("game", plyView, "tal_fan_77"),
      sheetLabel: panelMod.sheetLabel("game", plyView, "tal_fan_77"),
      back: { label: "Back to review", href: `/review/${G01_GAME_REF}?ply=36` },
      now: FIXTURE_NOW,
      timeZone: "Asia/Kolkata",
      suggestions: plyView.suggestions,
      inputRef: createRef<HTMLTextAreaElement>(),
      onInput: () => undefined,
      onSubmit: () => undefined,
      onStop: () => undefined,
      sheetExpanded: false,
      onToggleSheet: () => undefined,
      renew: null,
      ...extra,
    };
    const qc = new QueryClient();
    return html(createElement(QueryClientProvider, { client: qc }, createElement(panelMod.CoachPanel, props)));
  }
  const init = (quota = fixtureQuota("ok")) =>
    initCoach({ scope: "game", gameRef: G01_GAME_REF, threadRef: null, plyView: g01PlyView(), analysisStatus: "done", quota, explain: false, online: true, now: FIXTURE_NOW });

  it("suggested: the title, Back to review, the context label, the intro, the chips, the composer, both footer labels", () => {
    const out = panel(init());
    const t = text(out);
    assert.match(t, /Ask the coach/);
    assert.match(out, /href="\/review\/cm7coachfixturegame00000001\?ply=36"/);
    assert.match(t, /Position after 18…Bg3 · your game vs tal_fan_77/);
    assert.match(t, /What would you like to know about this position\?/);
    assert.match(out, /data-testid="coach-composer"/);
    assert.match(out, /data-testid="coach-quota-label">ENGINE-CHECKED ANSWERS</);
    assert.match(t, /Included in your membership/);
    assert.match(out, /role="log" aria-live="off"/);
    assert.match(out, /data-rc-scroll=""/);
  });

  it("a fair-use cap on load: the note, FAIR-USE PAUSE · RESETS · IN in the footer, input disabled", () => {
    const out = panel(init(fixtureQuota("day", FIXTURE_NOW)));
    assert.match(text(out), /You’ve reached today’s fair-use limit for coach questions\./);
    assert.match(out, /data-testid="coach-quota-label">FAIR-USE PAUSE · RESETS 00:00 · IN 8H 30M</);
    assert.match(out, /id="coach-q"[^>]*disabled=""/);
    // Before hydration the relative part waits for the client (no server/client text mismatch).
    assert.match(panel(init(fixtureQuota("day", FIXTURE_NOW)), { now: null }), /data-testid="coach-quota-label">FAIR-USE PAUSE</);
  });

  it("paywall: the RenewSheet replaces the footer, with the engine-line and Not now rows", () => {
    const s = coachReducer(init(), { type: "ENTITLEMENT", now: FIXTURE_NOW, entitled: false, reason: "trial_used" });
    const out = panel(s, {
      renew: { reason: "trial_used", redirectUrl: "/review/x/coach", onRenew: () => undefined, onEngineLine: () => undefined, onNotNow: () => undefined, onReopen: () => undefined },
    });
    // The sheet itself is a lazy chunk loaded with the paywall (its rows are checked in the browser on /dev/ui/coach):
    // the composer, chips and labels are gone from the footer.
    assert.match(out, /data-testid="coach-footer"><\/div>/);
    assert.doesNotMatch(out, /data-testid="coach-composer"/);
    // Not now: the sheet closes, the input stays disabled with MEMBERSHIP ENDED.
    const closed = panel(coachReducer(s, { type: "DISMISS_SHEET" }), { renew: { reason: "trial_used", redirectUrl: "/x", onRenew: () => undefined, onEngineLine: null, onNotNow: () => undefined, onReopen: () => undefined } });
    assert.match(closed, /data-testid="coach-quota-label">MEMBERSHIP ENDED</);
    assert.match(closed, /placeholder="Membership ended"/);
    // …and a Renew beside the label brings the sheet back (no dead end, verify-2 UI-7).
    assert.match(closed, /data-testid="coach-renew-again"[^>]*>Renew</);
    const reopened = coachReducer(coachReducer(s, { type: "DISMISS_SHEET" }), { type: "REOPEN_SHEET" });
    assert.equal(reopened.paywall?.sheetOpen, true);
    assert.equal(coachReducer(init(), { type: "REOPEN_SHEET" }).paywall, null, "no paywall: nothing to reopen");
  });

  it("not ready: the progress note and Back to review; analysis failed: the failed note", () => {
    const s = initCoach({ scope: "game", gameRef: G01_GAME_REF, threadRef: null, plyView: g01PlyView(), analysisStatus: "running", analysisPct: 64, quota: fixtureQuota("ok"), explain: false, online: true });
    const out = text(panel(s));
    assert.match(out, /The coach can answer once the review is ready · Analysing 64%/);
    const failed = initCoach({ scope: "game", gameRef: G01_GAME_REF, threadRef: null, plyView: g01PlyView(), analysisStatus: "failed", quota: fixtureQuota("ok"), explain: false, online: true });
    assert.match(text(panel(failed)), /The review couldn't finish, so the coach has nothing to check against yet\./);
  });

  it("a history renders oldest first, user then coach, with no intro", () => {
    const ctx = fixtureContext({ history: 3 });
    const out = panel(init(), { history: ctx.messages });
    assert.equal((out.match(/data-testid="coach-user-bubble"/g) ?? []).length, 3);
    assert.equal((out.match(/data-testid="coach-bubble"/g) ?? []).length, 3);
    assert.doesNotMatch(text(out), /What would you like to know/);
  });
});
