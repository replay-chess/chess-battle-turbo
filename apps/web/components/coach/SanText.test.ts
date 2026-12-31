// SanText (phase-07 plan §4.2.8, §11.2): SAN in mono, prose untouched, text nodes only (no markup injection).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { G01 } from "@repo/chess-analysis/fixtures/coach";
import { SanText, sanSegments } from "./SanText";

(globalThis as unknown as { React: typeof React }).React = React;

const sans = (text: string, moves?: string[]) => sanSegments(text, moves).filter((s) => s.san).map((s) => s.text);
const render = (props: React.ComponentProps<typeof SanText>) => renderToStaticMarkup(React.createElement(SanText, props));

describe("sanSegments", () => {
  it("the G-01 answers: every move in mono, squares and evals stay prose", () => {
    const why = G01.answers.find((a) => a.key === "why_marked")!.sentences;
    assert.deepEqual(why.map((s) => sans(s)), [["Qd2", "Rxf5"], ["Bg3"], ["Rxf5"], ["Rxf5", "Qd2"]]);
    // "the bishop on f5", "your rook on f1", "the f-file", "+2.7", "−0.6": not moves.
    assert.deepEqual(sans("Your rook on f1 sees it down the open f-file, so Rxf5 wins a whole piece."), ["Rxf5"]);
    assert.deepEqual(sans("The engine rates Rxf5 about +2.7 and Qd2 about −0.6."), ["Rxf5", "Qd2"]);
  });

  it("numbered moves, ellipses, castling, promotions, checks and disambiguation", () => {
    assert.deepEqual(sans("After 18…Bg3 you played 19.Qd2, not 19. Rxf5 or 18...Bg3."), ["18…Bg3", "19.Qd2", "19. Rxf5", "18...Bg3"]);
    assert.deepEqual(sans("17.b3 dropped the bishop; O-O-O and O-O were both legal."), ["17.b3", "O-O-O", "O-O"]);
    assert.deepEqual(sans("exd5 opens the file, e8=Q+ wins, Nbd7 and R1e2 defend, Qh7# ends it."), ["exd5", "e8=Q+", "Nbd7", "R1e2", "Qh7#"]);
    assert.deepEqual(sans("The engine line is 19.Rxf5 Bh2+ 20.Kh1 (+2.9)."), ["19.Rxf5", "Bh2+", "20.Kh1"]);
  });

  it("no false moves in words, URLs or numbers", () => {
    assert.deepEqual(sans("Be careful: a3-sized gaps, KQRBN, Nd5x, aNd5, version 1.2.3 and B2B sales."), []);
    assert.deepEqual(sans("Qd2s are not moves, neither is xNf3."), []);
  });

  it("bare pawn moves only when the verifier named them", () => {
    assert.deepEqual(sans("After b3 the knight takes on e3."), []);
    assert.deepEqual(sans("After b3 the knight takes on e3.", ["b3", "Nxe3"]), ["b3"]);
    assert.deepEqual(sans("b3 or b4? Play b4.", ["b4"]), ["b4", "b4"]);
    assert.deepEqual(sans("On f5 the bishop hangs.", ["f5; alert(1)"]), [], "only SAN-shaped extras are used");
  });

  it("segments rebuild the sentence exactly", () => {
    for (const a of G01.answers) {
      for (const s of a.sentences) assert.equal(sanSegments(s).map((x) => x.text).join(""), s);
    }
  });
});

describe("SanText", () => {
  it("renders moves in mono spans with translate=no", () => {
    const html = render({ text: "So Rxf5 wins a whole piece.", className: "x" });
    assert.equal(html, '<span class="x">So <span class="font-mono" translate="no">Rxf5</span> wins a whole piece.</span>');
  });

  it("markup in the text is escaped, never parsed", () => {
    const html = render({ text: '<img src=x onerror="alert(1)"> Rxf5 <script>alert(2)</script>' });
    assert.ok(!html.includes("<img"), html);
    assert.ok(!html.includes("<script"), html);
    assert.ok(html.includes("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"), html);
    assert.ok(html.includes('<span class="font-mono" translate="no">Rxf5</span>'));
  });

  it("only the moves the server checked are chips with a tooltip worded by their source; others stay plain mono", () => {
    const html = render({
      text: "19.Qd2 lets 19…Rxf5+ go.",
      checks: [
        { san: "Qd2", source: "game" },
        { san: "Rxf5", source: "engine" },
      ],
    });
    assert.equal((html.match(/data-checked=""/g) ?? []).length, 2, html);
    assert.equal((html.match(/title="Checked: legal here, from the engine’s line"/g) ?? []).length, 1, html);
    assert.equal((html.match(/title="Checked: the move played in this game"/g) ?? []).length, 1, html);
    const plain = render({ text: "19.Qd2 lets 19…Rxf5 go." });
    assert.ok(!plain.includes("data-checked") && !plain.includes("title="), plain);
  });

  it("FIX-3 S2: a move-looking token the verifier did not vouch for is never marked checked (verify-3 Rf1-f7)", () => {
    const html = render({ text: "Rf1-f7 wins a piece, then Rxf5.", checks: [{ san: "Rxf5", source: "engine" }] });
    assert.ok(html.includes('<span class="font-mono" translate="no">Rf1</span>'), html);
    assert.equal((html.match(/data-checked=""/g) ?? []).length, 1, html);
    const none = render({ text: "Rf1-f7 wins a piece.", checks: [] });
    assert.ok(!none.includes("data-checked"), none);
  });

  it("the component never uses dangerouslySetInnerHTML", () => {
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "SanText.tsx"), "utf8");
    assert.ok(!/dangerouslySetInnerHTML\s*[=:{]/.test(src.replace(/\/\/.*$/gm, "")));
  });
});
