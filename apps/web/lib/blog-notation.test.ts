// regression: blog-heading-digit-one (tester, /blog/game-of-the-century-byrne-vs-fischer-1956). The display serif
// (Instrument Serif, no alternate "1" in the served font) draws "1" like "l", so "25...Nxd1" read "25...Nxdl" and
// "11...Na4" read "ll...Na4". The headings draw move notation in the body font; plain numbers and years stay serif.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { baseMdxComponents, headingId } from "@/components/mdx/mdx-shared";
import { blogHeadingId, headingsOfSource } from "./blog-headings";
import { splitChessNotation } from "./blog-notation";

// tsconfig has jsx: "preserve", so tsx compiles the components' JSX to React.createElement (classic runtime).
(globalThis as { React?: typeof React }).React = React;

const WEB = path.resolve(import.meta.dirname, "..");
const notationOf = (s: string) => splitChessNotation(s).filter((r) => r.notation).map((r) => r.text);

describe("splitChessNotation", () => {
  it("finds the moves in the article's headings", () => {
    assert.deepEqual(notationOf("Moment 1: 11...Na4, a Knight Offered on the Edge"), ["11...Na4"]);
    assert.deepEqual(notationOf("Moment 5: The Count After 25...Nxd1"), ["25...Nxd1"]);
    assert.deepEqual(notationOf("Moment 3: 17...Be6, the Queen Sacrifice"), ["17...Be6"]);
  });

  it("move numbers, SAN, castling, checks, promotions and annotations", () => {
    assert.deepEqual(notationOf("Why 17.Kf1 Lost"), ["17.Kf1"]);
    assert.deepEqual(notationOf("The Finish: 41...Rc2#"), ["41...Rc2#"]);
    assert.deepEqual(notationOf("Black Castles: O-O, Then O-O-O"), ["O-O", "O-O-O"]);
    assert.deepEqual(notationOf("After e4 and exd5"), ["e4", "exd5"]);
    assert.deepEqual(notationOf("24.Rxd4!! and 25. Qh4e1+"), ["24.Rxd4!!", "25. Qh4e1+"]);
    assert.deepEqual(notationOf("Promotion: e8=Q+ or bxa1Q"), ["e8=Q+", "bxa1Q"]);
    assert.deepEqual(notationOf("1…e5 2.Nf3"), ["1…e5", "2.Nf3"]);
  });

  it("leaves years, plain numbers and words alone", () => {
    for (const s of ["The Game of the Century: Byrne vs Fischer, 1956", "Top 10 Traps", "Moment 4: The Windmill", "A4 Paper", "B2B", "Ne", "Be6x", "2Be6", "e9 and i4", "Chapter 1.2"]) {
      assert.deepEqual(notationOf(s), [], s);
    }
  });

  it("the runs join back to the input", () => {
    for (const s of ["Moment 1: 11...Na4, a Knight Offered on the Edge", "", "e4", "1956", "O-O!"]) {
      assert.equal(splitChessNotation(s).map((r) => r.text).join(""), s);
    }
    assert.deepEqual(splitChessNotation("After 25...Nxd1!"), [
      { text: "After ", notation: false },
      { text: "25...Nxd1!", notation: true },
    ]);
  });
});

describe("the MDX headings draw notation in the body font", () => {
  const md = baseMdxComponents({ InteractiveAnalysisBoard: () => null, MoveSequencePreview: () => null });
  const h2 = md.h2 as (p: { children: React.ReactNode }) => React.ReactElement;

  it("wraps the move, keeps the id and the text", () => {
    const text = "Moment 5: The Count After 25...Nxd1";
    const html = renderToStaticMarkup(h2({ children: text }));
    assert.match(html, /^<h2 id="moment-5-the-count-after-25nxd1" /);
    assert.match(html, /<span data-chess-notation="" class="font-sans">25\.\.\.Nxd1<\/span><\/h2>$/);
    assert.equal(html.replace(/<[^>]+>/g, ""), text);
  });

  it("a heading without notation renders as before (no span)", () => {
    const html = renderToStaticMarkup(h2({ children: "Moment 4: The Windmill" }));
    assert.equal(html, '<h2 id="moment-4-the-windmill" class="mb-4 mt-12 scroll-mt-28 font-serif text-3xl leading-tight text-cb-text">Moment 4: The Windmill</h2>');
  });

  it("every post's TOC ids still match the rendered h2 ids", () => {
    const src = readFileSync(path.join(WEB, "content/blog/game-of-the-century-byrne-vs-fischer-1956.mdx"), "utf8");
    const headings = headingsOfSource(src);
    assert.ok(headings.some((h) => h.text.includes("25...Nxd1")));
    for (const h of headings) {
      const html = renderToStaticMarkup(h2({ children: h.text }));
      assert.ok(html.startsWith(`<h2 id="${h.id}" `), h.text);
      assert.equal(headingId(h.text), blogHeadingId(h.text));
    }
  });
});
