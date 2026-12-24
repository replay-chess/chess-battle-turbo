// seo-r1: the Learn catalogue's article links (lib/blog-related.ts) point at published posts with their real titles.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { LEGEND_ARTICLES, POSITION_ARTICLES, articlesForLegend, articlesForPosition } from "./blog-related";

const BLOG = path.resolve(import.meta.dirname, "../content/blog");

/** title and draft of each post, read from its `export const metadata` block (no MDX compile under node:test). */
function posts(): Map<string, { title: string; draft: boolean }> {
  const out = new Map<string, { title: string; draft: boolean }>();
  for (const f of readdirSync(BLOG).filter((n) => n.endsWith(".mdx"))) {
    const src = readFileSync(path.join(BLOG, f), "utf8");
    const title = /^\s*title:\s*"([^"]+)"/m.exec(src)?.[1];
    assert.ok(title, `${f}: title`);
    out.set(f.slice(0, -4), { title, draft: /^\s*draft:\s*true/m.test(src) });
  }
  return out;
}

describe("blog-related: catalogue → article links", () => {
  const published = posts();
  for (const [kind, map] of [["legend", LEGEND_ARTICLES], ["position", POSITION_ARTICLES]] as const) {
    it(`every ${kind} entry names a published post by its title`, () => {
      for (const [slug, list] of Object.entries(map)) {
        assert.ok(list.length > 0, slug);
        for (const a of list) {
          const post = published.get(a.slug);
          assert.ok(post, `${slug} → ${a.slug} exists`);
          assert.equal(post.draft, false, `${a.slug} is published`);
          assert.equal(a.title, post.title, `${a.slug} title`);
        }
      }
    });
  }

  it("Fischer and the Byrne–Fischer position link to the Game of the Century; unknown slugs link nowhere", () => {
    assert.deepEqual(articlesForLegend("bobby-fischer").map((a) => a.slug), ["game-of-the-century-byrne-vs-fischer-1956"]);
    assert.deepEqual(articlesForPosition("byrne-fischer-1956").map((a) => a.slug), ["game-of-the-century-byrne-vs-fischer-1956"]);
    assert.deepEqual(articlesForLegend("nobody"), []);
    assert.deepEqual(articlesForPosition("nothing"), []);
  });
});
