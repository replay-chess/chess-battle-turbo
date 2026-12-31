// The coach context's pure parts (phase-07 plan D12, D15, D20, §4.3, §8.7): a stored game row → the facts input (the
// G-01 design game round-trips into the chess core's own input), the analysis states, the explained plies (LLM-verified
// `why` only), the per-ply view (contract PlyView; none until the analysis is done), the general board with the general
// chips, the titles, and that no statement selects a name into the facts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PlyView } from "@repo/contracts/http/coach";
import { G01 } from "@repo/chess-analysis/fixtures/coach";
import { encodeMove } from "@repo/chess-analysis/codec";
import { coachGameOf, coachGameSql, liveGuard, gamePlyView, generalPlyView, recentGamesSql, threadTailSql, threadTitle, type CoachGameRow } from "./context.server";

const G01_REF = "cg01000000000000000000001";

function g01Row(over: Partial<CoachGameRow> = {}): CoachGameRow {
  const g = G01.game;
  const moments = g.moments.map((m) => ({
    ply: m.ply,
    judgement: g.judgements[m.ply]!,
    playedUci: g.moves[m.ply]!,
    bestUci: "f1f5",
    accept: [],
    pv: "f1f5 g3h2 g1h1",
    winBefore: 70,
    winAfter: 40,
    intent: "attack",
    ask: "What should White play?",
    why: [{ t: "After Bg3 nothing of Black’s defends the bishop on f5.", v: false }],
    plan: { attack: "a", defend: "b", improve: "c", trade: "d", unsure: "e" },
    mistakeRef: null,
  }));
  return {
    gameId: 1n,
    ref: G01_REF,
    analysisStatus: "DONE",
    startingFen: g.startFen,
    startPly: g.startPly,
    moves: g.moves.join(" "),
    endMethod: g.endMethod,
    timeClass: g.timeClass,
    ecoCode: g.opening?.eco ?? null,
    openingName: g.opening?.name ?? null,
    color: g.userColor,
    result: g.result ? g.result.toUpperCase() : null,
    endedAt: new Date("2026-11-09T18:42:10Z"),
    opponentName: G01.opponentName,
    ratingBefore: g.userRating,
    opponentRating: 1203,
    accuracy: 71.4,
    gradedPlies: g.moves.length,
    totalPlies: g.moves.length,
    evals: [...g.evals],
    best: [...g.best],
    judgements: [...g.judgements],
    lines: g.lines,
    middlegamePly: g.division?.middlegamePly ?? null,
    endgamePly: g.division?.endgamePly ?? null,
    content: { v: 1, source: "template", summary: [], coachLine: null, phaseLine: "", headline: null, isClean: false, bestPly: g.bestPly ?? null, bestDecision: null, moments },
    progress: null,
    legendName: null,
    ...over,
  };
}

describe("coachGameOf", () => {
  it("the G-01 row → the chess core's own input (moves, evals, best, judgements, lines, moments, colour, result)", () => {
    const game = coachGameOf(g01Row());
    const g = G01.game;
    assert.deepEqual(game.input.moves, g.moves);
    assert.deepEqual(game.input.evals, g.evals);
    assert.deepEqual(game.input.best, g.best);
    assert.deepEqual(game.input.judgements, g.judgements);
    assert.deepEqual(game.input.lines, g.lines);
    assert.deepEqual(game.input.moments, g.moments.map((m) => ({ ply: m.ply })));
    assert.deepEqual([game.input.userColor, game.input.result, game.input.startFen, game.input.startPly], [g.userColor, g.result, g.startFen, g.startPly]);
    assert.equal(game.analysis.status, "done");
    assert.equal(game.opponentName, G01.opponentName);
    assert.ok(!JSON.stringify(game.input).includes(G01.opponentName), "no name in the facts input (D15)");
  });

  it("analysis states: done without arrays is none; queued/running → running; failed; skipped → none", () => {
    assert.equal(coachGameOf(g01Row({ evals: null })).analysis.status, "none");
    assert.equal(coachGameOf(g01Row({ analysisStatus: "QUEUED", evals: null })).analysis.status, "running");
    assert.equal(coachGameOf(g01Row({ analysisStatus: "RUNNING" })).analysis.status, "running");
    assert.equal(coachGameOf(g01Row({ analysisStatus: "FAILED" })).analysis.status, "failed");
    assert.equal(coachGameOf(g01Row({ analysisStatus: "SKIPPED" })).analysis.status, "none");
  });

  it("a live game (no end yet) is never analysed for the coach: not_ready, nothing explained (D12)", () => {
    const game = coachGameOf(g01Row());
    assert.equal(game.analysis.status, "done");
    const live = liveGuard(game, null);
    assert.deepEqual(live.analysis, { status: "none", gradedPlies: 0, totalPlies: 0 });
    assert.deepEqual(live.explainedPlies, []);
    assert.equal(gamePlyView(live, { ply: 36, explain: false, legendChip: false }), null, "no per-ply view: the screen shows not_ready");
    assert.equal(liveGuard(game, new Date()).analysis.status, "done");
  });

  it("explained plies only for an LLM review whose every `why` sentence is verified", () => {
    assert.deepEqual(coachGameOf(g01Row()).explainedPlies, []);
    const row = g01Row();
    const content = row.content as { source: string; moments: { ply: number; why: { t: string; v: boolean }[] }[] };
    content.source = "llm";
    content.moments[0]!.why = [{ t: content.moments[0]!.why[0]!.t, v: true }];
    assert.deepEqual(coachGameOf(row).explainedPlies, [content.moments[0]!.ply]);
  });
});

describe("per-ply views", () => {
  it("the game view at the asked ply (36) parses as PlyView with the explain card; none before the analysis is done", () => {
    const game = coachGameOf(g01Row());
    const view = PlyView.parse(gamePlyView(game, { ply: G01.askedPly, explain: true, legendChip: false }));
    assert.equal(view.ply, 36);
    // Round 7 D3: with the explain card the label names the move it explains (the board is the position before it).
    assert.equal(view.position.label, "Before 19.Qd2 · White to move");
    assert.equal(gamePlyView(game, { ply: G01.askedPly, explain: false, legendChip: false })!.position.label, "After 18…Bg3 · White to move");
    assert.equal(view.explain?.question, "Why was 19.Qd2 a miss?");
    assert.equal(view.explain?.cached, false);
    assert.ok(view.suggestions.some((s) => s.key === "why_marked"));
    assert.equal(gamePlyView(coachGameOf(g01Row({ analysisStatus: "RUNNING" })), { legendChip: false }), null);
    const dflt = gamePlyView(game, { legendChip: false });
    assert.equal(dflt?.ply, G01.game.moments[0]!.ply, "no ply → the first key moment");
  });

  it("the legend chip only with its flag", () => {
    const game = coachGameOf(g01Row({ legendName: "Mikhail Tal" }));
    assert.ok(!gamePlyView(game, { ply: 36, legendChip: false })!.suggestions.some((s) => s.key === "legend_style"));
    assert.ok(gamePlyView(game, { ply: 36, legendChip: true })!.suggestions.some((s) => s.key === "legend_style"));
  });

  it("the general board: the first key moment of the newest game, general chips, no explain card or starter", () => {
    const latest = coachGameOf(g01Row());
    const view = PlyView.parse(generalPlyView(latest, true));
    assert.equal(view.explain, null);
    assert.equal(view.starter, null);
    assert.deepEqual(view.suggestions.map((s) => s.key), ["lost_last", "explain_opening", "best_move_week"]);
    assert.equal(generalPlyView(null, false), null);
  });

  it("titles", () => {
    assert.equal(threadTitle(coachGameOf(g01Row())), `Your game vs ${G01.opponentName}`);
    assert.equal(threadTitle(coachGameOf(g01Row({ opponentName: " " }))), "Your game vs your opponent");
    assert.equal(threadTitle(null), "About your recent games");
  });
});

describe("statements", () => {
  it("the game read joins only the viewer's own player row (no admin peeking) and selects no player name into the facts", () => {
    const sql = coachGameSql(7n, G01_REF);
    assert.match(sql.text, /JOIN game_players gp ON gp\."gameId" = g\.id AND gp\."userId" = \$\d+\n/);
    // FIX-C (m6): the member's own handle of an imported game is read for the player bar only ("playerHandle", UI, like
    // opponentName); no other name column, and no name reaches the facts (CoachGameInput has no name field).
    const withoutHandle = sql.text.replace(/CASE WHEN g\.source <> 'REPLAY' THEN NULLIF\(CASE gp\.color WHEN 'w' THEN g\."whiteName" ELSE g\."blackName" END, ''\) END AS "playerHandle"/, "");
    assert.doesNotMatch(withoutHandle, /whiteName|blackName|u\.name/);
    assert.deepEqual(sql.values.slice(-2), [7n, G01_REF]);
  });
  it("the general read walks the member's finished, analysed games newest first", () => {
    const sql = recentGamesSql(7n, new Date("2026-11-18T12:00:00Z"), 5);
    assert.match(sql.text, /ORDER BY gp\."endedAt" DESC, gp\."gameId" DESC/);
    assert.match(sql.text, /w\.counts\[2\] > 0 OR w\.counts\[3\] > 0/);
    assert.equal(encodeMove("f1f5") > 0, true);
  });
  it("the thread read is keyed by (userId, kind, subjectKey)", () => {
    const sql = threadTailSql(7n, "GAME", G01_REF, 20);
    assert.match(sql.text, /t\."userId" = \$\d+ AND t\.kind = \$\d+::"CoachContextKind" AND t\."subjectKey" = \$\d+/);
  });
});

// 2026-12 dev browser pass: the coach bars dropped the provisional "?" and showed a bot as "800" where the review
// shows "≈800". The labels follow the review bar's rule.
import { ratingLabels } from "./context.server";

describe("player-bar rating labels (the review's rule)", () => {
  const game = { userRating: 1203, opponentRating: 800, opponentIsBot: true, timeClass: "RAPID" };
  it("a bot opponent is approximate; the member's own rating carries the pool's provisional mark", () => {
    const pools = [{ pool: "RAPID", rating: 1203, games: 2, source: "row" }] as unknown as Parameters<typeof ratingLabels>[1];
    assert.deepEqual(ratingLabels(game, pools), { opponentRatingLabel: "≈800", userRatingLabel: "1203?" });
  });
  it("no pool ratings (play-hub-v3 off) or an established pool: no mark; a member opponent: no ≈", () => {
    assert.deepEqual(ratingLabels({ ...game, opponentIsBot: false }, undefined), { opponentRatingLabel: "800", userRatingLabel: "1203" });
    const settled = [{ pool: "RAPID", rating: 1203, games: 40, source: "row" }] as unknown as Parameters<typeof ratingLabels>[1];
    assert.equal(ratingLabels(game, settled).userRatingLabel, "1203");
  });
});
