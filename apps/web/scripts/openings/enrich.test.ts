// J8 notes (phase-08 plan 6.4 J8, 6.6): the committed Italian Game notes pass every check (the drill line extends the
// opening's pgn and replays legally, one note per ply, opening names from the table), and each refusal is reported.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { planEnrich, readNotesFiles } from "./enrich";

describe("J8 enrich (notes)", () => {
  const italian = { id: 1n, slug: "italian-game", name: "Italian Game", pgn: "1. e4 e5 2. Nf3 Nc6 3. Bc4", isMainline: true, isActive: true, drillLine: null, moveNotes: null };
  const names = new Set(["Italian Game", "Italian Game: Giuoco Piano"]);
  const [file] = readNotesFiles();
  it("the committed Italian notes pass: the line extends the pgn, one note per ply, names from the table", () => {
    const p = planEnrich(file!, italian, names);
    assert.equal(p.action, "update");
    assert.equal(planEnrich(file!, { ...italian, drillLine: file!.drillLine, moveNotes: { v: 1, notes: file!.notes } }, names).action, "unchanged");
  });
  it("refuses a line that does not extend the pgn, an illegal move, a wrong note count and an unknown name", () => {
    const bad = (patch: Partial<typeof file>) => planEnrich({ ...file!, ...patch } as typeof file & object, italian, names);
    assert.match(bad({ drillLine: "d2d4 d7d5 c2c4 e7e6 b1c3 g8f6 c1g5 f8e7 e2e3 e8g8" }).issues.join(";"), /does not start with/);
    assert.match(bad({ drillLine: "e2e4 e7e5 g1f3 b8c6 f1c4 f8c5 c2c3 g8f6 d2d4 e5e4" }).issues.join(";"), /move 10 \(e5e4\) is illegal/);
    assert.match(bad({ notes: file!.notes.slice(0, 9) }).issues.join(";"), /9 notes for a 10-ply line/);
    assert.match(bad({ mentions: ["Italian Game: Two Knights"] }).issues.join(";"), /is not an openings.name/);
    assert.match(planEnrich(file!, { ...italian, isMainline: false }, names).issues.join(";"), /not the mainline/);
    assert.equal(planEnrich(file!, null, names).action, "invalid");
  });
});
