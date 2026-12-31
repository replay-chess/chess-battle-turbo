// OpeningStepper's pure parts (P8 plan S10): move labels, the idea per step, the keys and the last-move squares; and
// the module graph: the stepper (the whole client part of /openings/<slug>) must not reach chess.js (§9.5).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import * as React from "react";

(globalThis as unknown as { React: typeof React }).React = React;
const { ideaAfter, lastMoveOf, moveLabel, stepForKey } = await import("./opening-stepper-core");

const HERE = path.dirname(fileURLToPath(import.meta.url));

describe("OpeningStepper helpers", () => {
  it("labels moves as the board does", () => {
    assert.equal(moveLabel(0, "e4"), "1.e4");
    assert.equal(moveLabel(1, "e5"), "1…e5");
    assert.equal(moveLabel(4, "Bc4"), "3.Bc4");
    assert.equal(moveLabel(9, "exd4"), "5…exd4");
  });

  it("shows the intro at the start and the idea of the move just played", () => {
    const ideas = ["1.e4 takes the centre.", null, "Book move."];
    assert.equal(ideaAfter(0, ideas, "Open games."), "Open games.");
    assert.equal(ideaAfter(1, ideas, "Open games."), "1.e4 takes the centre.");
    assert.equal(ideaAfter(2, ideas, "Open games."), "");
    assert.equal(ideaAfter(3, ideas, "Open games."), "Book move.");
  });

  it("maps ← → Home End within the line", () => {
    assert.equal(stepForKey("ArrowRight", 3, 10), 4);
    assert.equal(stepForKey("ArrowRight", 10, 10), 10);
    assert.equal(stepForKey("ArrowLeft", 0, 10), 0);
    assert.equal(stepForKey("Home", 7, 10), 0);
    assert.equal(stepForKey("End", 2, 10), 10);
    assert.equal(stepForKey("a", 2, 10), null);
  });

  it("highlights the last move's squares", () => {
    assert.deepEqual(lastMoveOf("f1c4"), ["f1", "c4"]);
    assert.deepEqual(lastMoveOf("e7e8q"), ["e7", "e8"]);
    assert.equal(lastMoveOf(undefined), null);
  });
});

describe("the stepper reaches no chess.js (plan §9.5)", () => {
  it("imports nothing that imports chess.js", () => {
    const src = readFileSync(path.join(HERE, "OpeningStepper.tsx"), "utf8");
    const imports = [...src.matchAll(/^import [^;]*? from "([^"]+)";/gm)].map((m) => m[1]!);
    assert.ok(!imports.includes("chess.js"));
    for (const spec of imports) {
      assert.ok(!spec.startsWith("@repo/chess-training"), `${spec}: TRN's line/accept modules use chess.js`);
      assert.ok(spec !== "@/components/board/Board", "the interactive board belongs to the drill");
    }
    // The static board and the kit modules it pulls in are chess.js-free.
    for (const file of ["../board/StaticBoard.tsx", "../board/geometry.ts", "./useVisitor.ts", "./openings-telemetry.ts"]) {
      assert.doesNotMatch(readFileSync(path.join(HERE, file), "utf8"), /from "chess\.js"/, file);
    }
  });
});
