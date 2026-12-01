// The §12.1 row TRN/opening/drill.test (phase-08 plan §8.8, S11, D8-10): a whole drill run through the pure modules,
// line → user colour → move judging → grade → card due → due label, the way LineDrill (WP-4) and LRN-3 (WP-8) chain
// them. Real data: the repo's ECO catalogue rows (Italian C50, Sicilian B20, Queen's Gambit D06 from
// `apps/web/public/openings/*.tsv`) and WP-0's committed fixtures (`learn/italian-drill.json`, `learn/transpositions.json`).
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { createScheduler } from "../fsrs";
import { decodeOpeningItemKey, openingItemKey, parseItemKey } from "../items";
import { localParts } from "../tz";
import { isAccepted, judgeDrillMove } from "./accept";
import { openingDueLabel } from "./due-label";
import { drillGrade, gradeOpeningDrill, openingCardSeed, type DrillOutcome } from "./grade";
import { buildDrill, replayUcis, type OpeningDrill } from "./line";
import { isUserPly, opponentMovesFirst, userMoveCount } from "./user-color";

const require = createRequire(import.meta.url);
const fixture = <T>(p: string): T => JSON.parse(readFileSync(require.resolve(`@repo/chess-fixtures/learn/${p}`), "utf8")) as T;
const ITALIAN = fixture<{ pgn: string; drillLine: string; finalFen: string; userColor: "w" | "b"; userMoves: number }>("italian-drill.json");
const TRANS = fixture<{ pairs: { a: string[]; b: string[]; sameEpd: boolean }[] }>("transpositions.json");

const ECO_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../apps/web/public/openings");
function ecoRow(eco: string, name: string): { pgn: string } {
  const file = readFileSync(resolve(ECO_DIR, `${eco[0]!.toLowerCase()}.tsv`), "utf8");
  const line = file.split("\n").find((l) => l.startsWith(`${eco}\t${name}\t`));
  assert.ok(line, `${eco} ${name} in the catalogue`);
  return { pgn: line.split("\t")[2]!.trim() };
}

/**
 * One LineDrill run: the opponent's plies autoplay; at each user ply the member plays `tries[k]` (wrong moves first,
 * then an accepted one) or asks for the move (`"hint"` plays the expected move as shown). Wrong moves slide back, so
 * the board never leaves the line. Returns the counts LRN-3 takes.
 */
function runDrill(d: OpeningDrill, tries: Record<number, string[]> = {}): DrillOutcome & { verdicts: string[] } {
  let fen = d.startFen;
  let mistakes = 0;
  let hintsUsed = 0;
  const verdicts: string[] = [];
  d.plies.forEach((ply, i) => {
    if (!isUserPly(i, d.userColor)) {
      fen = ply.fen;
      return;
    }
    for (const t of tries[i] ?? [ply.uci]) {
      if (t === "hint") {
        hintsUsed += 1;
        verdicts.push("hint");
        fen = ply.fen;
        return;
      }
      const j = judgeDrillMove(fen, t, ply);
      verdicts.push(j.verdict);
      if (isAccepted(j.verdict)) {
        fen = j.fen!;
        return;
      }
      mistakes += 1;
    }
    throw new Error(`ply ${i} never accepted`);
  });
  assert.equal(fen.split(" ").slice(0, 4).join(" "), d.plies.at(-1)!.fen.split(" ").slice(0, 4).join(" "));
  return { mistakes, hintsUsed, verdicts };
}

const NO_FUZZ = createScheduler({ fuzz: false });

describe("user colour", () => {
  it("Italian White, Sicilian Black, Queen's Gambit White (from the catalogue rows)", () => {
    assert.equal(buildDrill(ecoRow("C50", "Italian Game")).userColor, "w");
    assert.equal(buildDrill(ecoRow("B20", "Sicilian Defense")).userColor, "b");
    assert.equal(buildDrill(ecoRow("D06", "Queen's Gambit")).userColor, "w");
  });

  it("a Black line opens with White's autoplayed move", () => {
    const sic = buildDrill({ pgn: ecoRow("B20", "Sicilian Defense").pgn, drillLine: "e2e4 c7c5 g1f3 d7d6" });
    assert.equal(opponentMovesFirst(sic.userColor), true);
    assert.equal(isUserPly(0, sic.userColor), false);
    const r = runDrill(sic);
    assert.deepEqual(r.verdicts, ["exact", "exact"]);
  });
});

describe("drillLine must extend pgn", () => {
  it("the Italian drill line extends C50 and ends on the fixture FEN with 5 White moves", () => {
    const d = buildDrill({ ...ecoRow("C50", "Italian Game"), drillLine: ITALIAN.drillLine });
    assert.equal(d.plies.at(-1)!.fen, ITALIAN.finalFen);
    assert.equal(d.userColor, ITALIAN.userColor);
    assert.equal(userMoveCount(d.plies.length, d.userColor), ITALIAN.userMoves);
  });

  it("a drill line that leaves the pgn is refused", () => {
    assert.throws(() => buildDrill({ ...ecoRow("C50", "Italian Game"), drillLine: "e2e4 e7e5 g1f3 b8c6 f1b5" }));
  });
});

describe("acceptance by UCI and by EPD", () => {
  it("a clean run is all exact", () => {
    const d = buildDrill({ ...ecoRow("C50", "Italian Game"), drillLine: ITALIAN.drillLine });
    const r = runDrill(d);
    assert.deepEqual(r.verdicts, ["exact", "exact", "exact", "exact", "exact"]);
    assert.deepEqual({ mistakes: r.mistakes, hintsUsed: r.hintsUsed }, { mistakes: 0, hintsUsed: 0 });
  });

  it("the transposition 1.Nf3 Nc6 2.e4 e5 vs 1.e4 e5 2.Nf3 Nc6 is accepted by EPD", () => {
    // The board reached 1.Nf3 Nc6 2.e4 by the other order; the line expects 1.e4 e5 2.Nf3 Nc6 after the next ply.
    const [pair] = TRANS.pairs.filter((p) => p.sameEpd && p.a[0] === "g1f3");
    assert.ok(pair);
    const board = replayUcis(pair.a.slice(0, 3)).at(-1)!.fen;
    const expected = replayUcis(pair.b).at(-1)!;
    const j = judgeDrillMove(board, pair.a[3]!, expected);
    assert.equal(j.verdict, "transposition");
    assert.equal(j.fen!.split(" ").slice(0, 4).join(" "), expected.fen.split(" ").slice(0, 4).join(" "));
  });

  it("the fixture's non-transposition is wrong", () => {
    const [pair] = TRANS.pairs.filter((p) => !p.sameEpd);
    assert.ok(pair);
    const board = replayUcis(pair.a.slice(0, 2)).at(-1)!.fen;
    const expected = replayUcis(pair.b.slice(0, 3)).at(-1)!;
    assert.equal(judgeDrillMove(board, pair.a[2]!, expected).verdict, "wrong");
  });
});

describe("grade mapping and the card", () => {
  const d = buildDrill({ ...ecoRow("C50", "Italian Game"), drillLine: ITALIAN.drillLine });
  const seed = openingCardSeed({ openingId: 812n, lineUcis: d.plies.map((p) => p.uci), userColor: d.userColor });
  const prefs = { timeZone: "Europe/London" };

  it("itemKey = o_ + sqid(openingId)", () => {
    assert.equal(seed.itemKey, openingItemKey(812n));
    assert.equal(decodeOpeningItemKey(seed.itemKey), 812);
    assert.deepEqual(parseItemKey(seed.itemKey), { kind: "opening", openingId: 812 });
  });

  it("clean → GOOD, a wrong move → HARD, a hint → HARD", () => {
    assert.equal(drillGrade(runDrill(d)), "good");
    assert.equal(drillGrade(runDrill(d, { 2: ["f1b5", "g1f3"] })), "hard");
    assert.equal(drillGrade(runDrill(d, { 4: ["hint"] })), "hard");
  });

  it("due snapping to 08:00 local across the Europe/London change, and the dueLabel forms", () => {
    const fri = new Date("2026-10-23T18:00:00Z"); // Friday 19:00 BST; the clocks go back on Sunday 25th
    const clean = gradeOpeningDrill({ card: null, itemKey: seed.itemKey, outcome: runDrill(d), now: fri, prefs, sched: NO_FUZZ });
    assert.equal(clean.created, true);
    assert.equal(clean.due.toISOString(), "2026-10-27T08:00:00.000Z");
    assert.equal(openingDueLabel(clean.due, fri, prefs.timeZone), "Tue 08:00");
    const hinted = gradeOpeningDrill({ card: null, itemKey: seed.itemKey, outcome: runDrill(d, { 0: ["hint"] }), now: fri, prefs, sched: NO_FUZZ });
    assert.equal(hinted.due.toISOString(), "2026-10-25T08:00:00.000Z");
    assert.equal(openingDueLabel(hinted.due, fri, prefs.timeZone), "Sun 08:00");
    for (const due of [clean.due, hinted.due]) assert.equal(localParts(due, "Europe/London").h, 8);
    // "Tomorrow 08:00" when the card is due the next training day; "Nov 6"-style beyond six days.
    assert.equal(openingDueLabel(hinted.due, new Date("2026-10-24T12:00:00Z"), prefs.timeZone), "Tomorrow 08:00");
    assert.equal(openingDueLabel(new Date("2026-11-06T08:00:00Z"), fri, prefs.timeZone), "Nov 6");
  });

  it("not-due practice does not reschedule; a due review does", () => {
    const now = new Date("2026-11-19T10:00:00Z");
    const created = gradeOpeningDrill({ card: null, itemKey: seed.itemKey, outcome: runDrill(d), now, prefs, sched: NO_FUZZ });
    const card = created.scheduled!.card;
    const practice = gradeOpeningDrill({ card, itemKey: seed.itemKey, outcome: runDrill(d), now: new Date("2026-11-20T10:00:00Z"), prefs, sched: NO_FUZZ });
    assert.equal(practice.rescheduled, false);
    assert.equal(practice.due.getTime(), card.due.getTime());
    assert.equal(practice.attempt.grade, null);
    const review = gradeOpeningDrill({ card, itemKey: seed.itemKey, outcome: runDrill(d), now: new Date(card.due.getTime() + 3_600_000), prefs, sched: NO_FUZZ });
    assert.equal(review.rescheduled, true);
    assert.ok(review.due.getTime() > card.due.getTime());
  });
});
