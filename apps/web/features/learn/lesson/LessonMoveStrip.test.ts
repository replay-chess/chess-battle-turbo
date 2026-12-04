// regression: lesson-movelist-spoiler (staging pass 8-9-11 M5). The lesson's move list printed every ply of the line
// from the start, so "13.Rxd7", "16.Qb8+" and "17.Rd8#" (the three challenge answers) stood beside "What did Morphy
// play?". Only the plies already played may be in the markup. Data: the Opera Game lesson (content/lessons, replayed
// from the committed PGN with chess.js).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { pgnSans, replaySans } from "@repo/chess-training/opening/line";
import { moveLabel } from "@repo/chess-training/lesson/sentence";
import { LessonMoveStrip } from "./LessonMoveStrip";

// tsconfig has jsx: "preserve", so tsx compiles the component's JSX to React.createElement (classic runtime).
(globalThis as { React?: typeof React }).React = React;

const WEB = path.resolve(import.meta.dirname, "../../..");
const content = JSON.parse(readFileSync(path.join(WEB, "content/lessons/morphy-opera-game.json"), "utf8")) as {
  startPly: number;
  endPly: number;
  checkpoints: { ply: number }[];
};
const plies = replaySans(pgnSans(readFileSync(path.join(WEB, "content/lessons/sources/morphy-opera-game.pgn"), "utf8")));
const steps = plies.slice(content.startPly, content.endPly).map((p, i) => {
  const ply = content.startPly + i + 1;
  return { ply, san: p.san, checkpoint: content.checkpoints.some((c) => c.ply === ply) ? {} : null };
});
const answers = steps.filter((s) => s.checkpoint).map((s) => moveLabel(s.ply, s.san));
const render = (pl: number) => renderToStaticMarkup(createElement(LessonMoveStrip, { steps, pl }));

describe("LessonMoveStrip", () => {
  it("the Opera Game's three challenges are 13.Rxd7, 16.Qb8+ and 17.Rd8#", () => {
    assert.deepEqual(answers, ["13.Rxd7", "16.Qb8+", "17.Rd8#"]);
  });

  it("at each challenge, its answer and every later move are absent from the markup", () => {
    for (const cp of content.checkpoints) {
      const html = render(cp.ply - 1);
      for (const s of steps.filter((x) => x.ply >= cp.ply)) {
        assert.equal(html.includes(`>${moveLabel(s.ply, s.san)}<`), false, `ply ${cp.ply - 1}: ${moveLabel(s.ply, s.san)} is listed`);
      }
      const last = steps.find((x) => x.ply === cp.ply - 1);
      if (last) assert.match(html, new RegExp(`aria-current="step"[^>]*>${moveLabel(last.ply, last.san).replace(/[.+#…]/g, "\\$&")}`));
    }
  });

  it("an answered challenge is listed and flagged; nothing is listed before the first ply", () => {
    const first = content.checkpoints[0]!.ply;
    const html = render(first);
    assert.match(html, /data-checkpoint=""[^>]*>13\.Rxd7<span class="sr-only"> \(challenge\)<\/span>/);
    assert.equal(html.includes("16.Qb8+"), false);
    assert.match(render(content.startPly), /<div class="ls-moves ls-side" hidden="">/);
  });
});
