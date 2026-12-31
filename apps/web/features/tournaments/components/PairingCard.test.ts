// PairingCard and ResultSummary, server-rendered (phase-12 plan §4.4 `idle`, §5.4 `rate_limited`, §4.8 coach line).
import assert from "node:assert/strict";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { before, describe, it } from "node:test";

(globalThis as unknown as { React: typeof React }).React = React;
let card: typeof import("./PairingCard");
let summary: typeof import("./ResultSummary");
before(async () => {
  card = await import("./PairingCard");
  summary = await import("./ResultSummary");
});

const idle = { view: "idle", meLine: "YOU: 3RD · 14 PTS · 6 GAMES", streak: 1, fire: false, rating: 1184, searchingMs: 0, endingSoon: false, closed: false, maintenance: false, offline: false } as const;

describe("PairingCard: a rate-limited Find Match (plan §5.4; verify-1-cycle-2 plan 5)", () => {
  it("is disabled and says why while the cooldown runs", () => {
    const html = renderToStaticMarkup(React.createElement(card.PairingCard, { ...idle, cooldown: true }));
    assert.match(html, /<button[^>]*disabled=""[^>]*aria-describedby="tn-pair-cool"[^>]*data-testid="find-match"|<button[^>]*aria-describedby="tn-pair-cool"[^>]*disabled=""/);
    assert.match(html, /id="tn-pair-cool"[^>]*>You searched a moment ago\. Try again in a few seconds\./);
  });
  it("is enabled again without it", () => {
    const html = renderToStaticMarkup(React.createElement(card.PairingCard, { ...idle, cooldown: false }));
    const button = /<button[^>]*data-testid="find-match"[^>]*>/.exec(html)?.[0] ?? "";
    assert.ok(button && !/\sdisabled=""/.test(button), button);
    assert.ok(!html.includes("tn-pair-cool"));
  });
});

describe("ResultSummary: the coach line (verify-1-cycle-2 UI 6)", () => {
  const me = { played: true, rank: 6, of: 6, score: 0, games: 1, w: 0, d: 0, l: 1, ratingDelta: null, bestGame: null, coachMoments: null, pendingAnalyses: 0, rows: [] };
  it("a game nobody could review: no coach paragraph at all (never '0 moments', never the pending promise)", () => {
    const html = renderToStaticMarkup(React.createElement(summary.ResultSummary, { me, slug: "endgame-evening-bh3-240", pool: "blitz" }));
    assert.ok(!html.includes('data-testid="result-coach"'), html);
    assert.ok(!/flagged|Coach notes arrive/.test(html));
  });
  it("pending reviews say so; reviewed ones count", () => {
    assert.equal(summary.coachLineOf({ ...me, pendingAnalyses: 1 }), "Coach notes arrive when your reviews finish.");
    assert.equal(summary.coachLineOf({ ...me, coachMoments: 2 }), "The coach flagged 2 moments across your game.");
  });
});
