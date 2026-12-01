// The v3 article contents (phase-11 plan S7): heading ids equal mdx-components.tsx's `headingId` (the same three
// replacements, checked on the posts in content/blog), code fences and h3 are skipped.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";
import { blogHeadingId, headingsOfSource } from "./blog-headings";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("blog headings", () => {
  it("ids as the MDX h2 renders them", () => {
    assert.equal(blogHeadingId("Why the Game Ended"), "why-the-game-ended");
    assert.equal(blogHeadingId("24.Rxd4!!"), "24rxd4");
    assert.equal(blogHeadingId("Counterplay Or Retreat"), "counterplay-or-retreat");
  });

  it("## lines only, outside code fences, emphasis stripped", () => {
    const src = ["# Title", "## One", "### Sub", "```", "## not a heading", "```", "## **Two** ##", "text ## no"].join("\n");
    assert.deepEqual(headingsOfSource(src), [
      { id: "one", text: "One" },
      { id: "two", text: "Two" },
    ]);
  });

  it("the posts: every heading has a unique id that the MDX h2 (components/mdx/mdx-shared.tsx) renders the same way", () => {
    const mdx = readFileSync(path.join(WEB, "components/mdx/mdx-shared.tsx"), "utf8");
    assert.match(mdx, /\.toLowerCase\(\)\s*\.replace\(\/\[\^a-z0-9\\s-\]\/g, ""\)\s*\.trim\(\)\s*\.replace\(\/\\s\+\/g, "-"\)/);
    const dir = path.join(WEB, "content/blog");
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".mdx"))) {
      const hs = headingsOfSource(readFileSync(path.join(dir, f), "utf8"));
      assert.ok(hs.length >= 2, f);
      assert.equal(new Set(hs.map((h) => h.id)).size, hs.length, f);
    }
  });
});
