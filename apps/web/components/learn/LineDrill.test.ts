// LineDrill's pure core (P8 plan S11, §8.8): the drill reducer driven by the real judge (`@repo/chess-training/
// opening/accept`, chess.js) over real lines — WP-0's committed fixtures (`learn/italian-drill.json`,
// `learn/transpositions.json`) and the repo's ECO catalogue (`public/openings/*.tsv`, the rows the seed loads). The
// interactive board itself is exercised by e2e/specs/learn/opening-drill.spec.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { judgeDrillMove, wrongMoveStatus } from "@repo/chess-training/opening/accept";
import { buildDrill, replayUcis, type OpeningDrill as TrnDrill } from "@repo/chess-training/opening/line";

(globalThis as unknown as { React: typeof React }).React = React;
const drill = await import("./line-drill-core");
const {
  drillIdea,
  drillProgress,
  drillReducer,
  drillResult,
  drillStateName,
  expectedPly,
  initDrill,
  isComplete,
  isUserTurn,
  openingShortName,
  replyDue,
} = drill;
type DrillScript = import("./line-drill-core").DrillScript;
type DrillState = import("./line-drill-core").DrillState;

const require = createRequire(import.meta.url);
const fixture = <T>(p: string): T => JSON.parse(readFileSync(require.resolve(`@repo/chess-fixtures/learn/${p}`), "utf8")) as T;
const ITALIAN = fixture<{ pgn: string; drillLine: string; finalFen: string; userColor: "w" | "b"; userMoves: number }>("italian-drill.json");
const TRANS = fixture<{ pairs: { a: string[]; b: string[]; sameEpd: boolean }[] }>("transpositions.json");

const ECO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../public/openings");
/** WP-0's notes for the Italian (the content J8's enrich step writes to `openings.moveNotes`). */
const ITALIAN_NOTES = JSON.parse(
  readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../content/openings/notes/italian-game.json"), "utf8"),
) as { drillLine: string; notes: string[] };
function ecoRow(eco: string, name: string): { pgn: string } {
  const line = readFileSync(path.join(ECO_DIR, `${eco[0]!.toLowerCase()}.tsv`), "utf8")
    .split("\n")
    .find((l) => l.startsWith(`${eco}\t${name}\t`));
  assert.ok(line, `${eco} ${name} is in the catalogue`);
  return { pgn: line.split("\t")[2]!.trim() };
}

/** The contract's script, as `getDrill()` builds it (`lib/data/catalog/drill.ts`). */
function scriptOf(d: TrnDrill, name: string, intro = "Open Games & French Defense: intro."): DrillScript {
  return {
    name,
    startFen: d.startFen,
    userColor: d.userColor,
    plies: { san: d.plies.map((p) => p.san), uci: d.plies.map((p) => p.uci), fens: d.plies.map((p) => p.fen) },
    ideas: d.ideas,
    intro,
  };
}

/** One user move through the real judge, as LineDrill's onMove does. */
function play(s: DrillState, script: DrillScript, uci: string, at: number): DrillState {
  const expected = expectedPly(s, script)!;
  const j = judgeDrillMove(s.fen, uci, expected);
  const status = j.san ? wrongMoveStatus(j.san, openingShortName(script.name), script.ideas[s.pl] ?? null) : "";
  return drillReducer(s, { type: "move", judgement: j, status, at }, script);
}

const reply = (s: DrillState, script: DrillScript, at: number) => drillReducer(s, { type: "reply", at }, script);

const italian = scriptOf(
  buildDrill({ ...ecoRow("C50", "Italian Game"), drillLine: ITALIAN_NOTES.drillLine, moveNotes: ITALIAN_NOTES.notes }),
  "Italian Game",
);

describe("LineDrill reducer: the Italian Game drill (WP-0's line)", () => {
  it("is a White drill of 10 plies, 5 user moves, ending on the fixture's FEN", () => {
    assert.equal(italian.userColor, ITALIAN.userColor);
    assert.equal(italian.plies.uci.length, 10);
    assert.equal(drillProgress({ pl: 0 }, italian).total, ITALIAN.userMoves);
    assert.equal(italian.plies.fens.at(-1), ITALIAN.finalFen);
    assert.equal(ITALIAN_NOTES.drillLine, ITALIAN.drillLine, "the content file and the fixture agree");
  });

  it("a clean run: user moves are judged exact, replies autoplay, the result is {0, 0, time}", () => {
    let s = drillReducer(initDrill(italian), { type: "start", at: 1_000 }, italian);
    let t = 1_000;
    while (!isComplete(s, italian)) {
      t += 500;
      if (isUserTurn(s, italian)) s = play(s, italian, italian.plies.uci[s.pl]!, t);
      else {
        assert.ok(replyDue(s, italian));
        s = reply(s, italian, t);
      }
    }
    assert.equal(s.fen, ITALIAN.finalFen);
    assert.deepEqual(drillResult(s), { mistakes: 0, hintsUsed: 0, timeMs: 5_000 });
    assert.equal(drillProgress(s, italian).done, 5);
    assert.equal(drillStateName(s, italian, "out"), "complete_out");
    assert.equal(drillStateName(s, italian, "member"), "complete_local");
  });

  it("a wrong move counts a mistake, shows the status, and slides back without moving the line", () => {
    let s = drillReducer(initDrill(italian), { type: "start", at: 0 }, italian);
    s = play(s, italian, "e2e4", 1);
    s = reply(s, italian, 2);
    const before = s;
    s = play(s, italian, "b1c3", 3); // 2.Nc3 instead of 2.Nf3
    assert.equal(s.mistakes, 1);
    assert.equal(s.pl, before.pl, "the line did not advance");
    assert.equal(s.wrong?.status, "Nc3 is a fine move, but it isn't the Italian. 2.Nf3 develops with tempo: it attacks e5.");
    assert.equal(drillStateName(s, italian, "out"), "wrong");
    assert.equal(isUserTurn(s, italian), false, "no move while the wrong one is on show");
    s = drillReducer(s, { type: "revert" }, italian);
    assert.equal(s.wrong, null);
    assert.equal(s.fen, before.fen, "the board is back where it was");
    assert.equal(isUserTurn(s, italian), true);
    // regression: drill-wrong-status-persists (staging pass 8-9-11 m7): the status outlives the slide-back and goes
    // with the next action.
    assert.equal(s.notice, "Nc3 is a fine move, but it isn't the Italian. 2.Nf3 develops with tempo: it attacks e5.");
    assert.equal(drillReducer(s, { type: "hint" }, italian).notice, null, "Show the Move clears it");
    s = play(s, italian, "g1f3", 4);
    assert.equal(s.notice, null, "the right move clears it");
    assert.equal(drillReducer({ ...s, notice: "x" }, { type: "restart", at: 5 }, italian).notice, null, "a restart clears it");
  });

  it("Show the Move counts one hint per ply, and the move then clears it", () => {
    let s = drillReducer(initDrill(italian), { type: "start", at: 0 }, italian);
    s = drillReducer(s, { type: "hint" }, italian);
    s = drillReducer(s, { type: "hint" }, italian);
    assert.equal(s.hintsUsed, 1);
    assert.equal(drillStateName(s, italian, "out"), "hint");
    assert.deepEqual(expectedPly(s, italian), { uci: "e2e4", fen: italian.plies.fens[0] });
    s = play(s, italian, "e2e4", 10);
    assert.equal(s.hint, false);
    assert.equal(drillStateName(s, italian, "out"), "drilling");
  });

  it("an illegal move is ignored; nothing moves before the run starts", () => {
    let s = initDrill(italian);
    assert.equal(isUserTurn(s, italian), false, "not started: the kit has not loaded");
    s = drillReducer(s, { type: "start", at: 0 }, italian);
    const same = play(s, italian, "e2e5", 1);
    assert.equal(same, s);
  });

  it("Restart is a new run from the start (practice repeat)", () => {
    let s = drillReducer(initDrill(italian), { type: "start", at: 0 }, italian);
    s = play(s, italian, "d2d4", 1);
    s = drillReducer(s, { type: "revert" }, italian);
    s = drillReducer(s, { type: "restart", at: 50 }, italian);
    assert.equal(s.run, 1);
    assert.equal(s.pl, 0);
    assert.equal(s.mistakes, 0);
    assert.equal(s.startedAt, 50);
  });

  it("the idea follows the last move played; the intro before the first", () => {
    assert.equal(drillIdea({ pl: 0 }, italian), "Open Games & French Defense: intro.");
    assert.equal(drillIdea({ pl: 1 }, italian), "1.e4 takes the centre and opens lines for the queen and bishop.");
    assert.equal(drillIdea({ pl: 10 }, italian), "5…exd4 takes. Now 6.cxd4 gives White a big centre.");
    // Without notes: "Book move." inside the opening's own line, nothing beyond it.
    const bare = scriptOf(buildDrill({ ...ecoRow("C50", "Italian Game"), drillLine: ITALIAN.drillLine }), "Italian Game");
    assert.equal(drillIdea({ pl: 5 }, bare), "Book move.");
    assert.equal(drillIdea({ pl: 6 }, bare), "");
  });
});

describe("LineDrill reducer: a Black-side line", () => {
  // Philidor Defense (C41) 1.e4 e5 2.Nf3 d6: the last ply is Black's, so the user plays Black.
  const philidor = scriptOf(buildDrill(ecoRow("C41", "Philidor Defense")), "Philidor Defense");

  it("opens with White's move playing by itself", () => {
    assert.equal(philidor.userColor, "b");
    const s = drillReducer(initDrill(philidor), { type: "start", at: 0 }, philidor);
    assert.equal(isUserTurn(s, philidor), false);
    assert.equal(replyDue(s, philidor), true);
    const after = reply(s, philidor, 400);
    assert.equal(after.pl, 1);
    assert.equal(isUserTurn(after, philidor), true);
    assert.deepEqual(drillProgress(after, philidor), { done: 0, total: 2 });
  });
});

describe("LineDrill reducer: transpositions are accepted by EPD (FX learn/transpositions.json)", () => {
  const scriptFor = (line: string[], userColor?: "w" | "b"): DrillScript => {
    const plies = replayUcis(line);
    return {
      name: "Test Line",
      startFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      userColor: userColor ?? (line.length % 2 === 1 ? "w" : "b"),
      plies: { san: plies.map((p) => p.san), uci: plies.map((p) => p.uci), fens: plies.map((p) => p.fen) },
      ideas: plies.map(() => null),
      intro: "",
    };
  };

  for (const pair of TRANS.pairs.filter((p) => p.sameEpd)) {
    it(`${pair.a.join(" ")} reaches ${pair.b.join(" ")}: the transposing move is accepted`, () => {
      // The line is `b`; the user's board reached the position before its last ply by `a`'s move order.
      const script = scriptFor(pair.b);
      const board = replayUcis(pair.a.slice(0, -1)).at(-1)!.fen;
      const s: DrillState = { ...initDrill(script, 0, 0), pl: pair.b.length - 1, fen: board };
      assert.equal(isUserTurn(s, script), true);
      assert.notEqual(pair.a.at(-1), pair.b.at(-1), "a different move from the line's");
      const after = play(s, script, pair.a.at(-1)!, 100);
      assert.equal(isComplete(after, script), true, "the transposing move completes the line");
      assert.equal(after.mistakes, 0);
      assert.equal(after.fen.split(" ").slice(0, 4).join(" "), script.plies.fens.at(-1)!.split(" ").slice(0, 4).join(" "));
    });
  }

  for (const pair of TRANS.pairs.filter((p) => !p.sameEpd)) {
    it(`${pair.a.join(" ")} is not ${pair.b.join(" ")}: the diverging move is wrong`, () => {
      const at = pair.a.findIndex((m, i) => m !== pair.b[i]);
      // Drill the side that diverges (here White's 2.Bc4 line, the user tries 2.Nf3).
      const script = scriptFor(pair.b, at % 2 === 0 ? "w" : "b");
      const board = at === 0 ? script.startFen : replayUcis(pair.b.slice(0, at)).at(-1)!.fen;
      const s: DrillState = { ...initDrill(script, 0, 0), pl: at, fen: board };
      if (!isUserTurn(s, script)) return assert.fail("the diverging ply must be the user's in this fixture");
      const after = play(s, script, pair.a[at]!, 100);
      assert.equal(after.mistakes, 1);
      assert.ok(after.wrong);
      assert.equal(after.pl, at);
    });
  }
});

describe("openingShortName", () => {
  it("drops the variation and the family word", () => {
    assert.equal(openingShortName("Italian Game"), "Italian");
    assert.equal(openingShortName("Sicilian Defense: Najdorf Variation, English Attack"), "Sicilian");
    assert.equal(openingShortName("Ruy Lopez"), "Ruy Lopez");
    assert.equal(openingShortName("Queen's Gambit Declined"), "Queen's Gambit Declined");
    assert.equal(openingShortName("English Opening"), "English");
  });
});
