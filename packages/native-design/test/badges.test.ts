import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { badgePictures } from "../src/badges";
import { ANDROID, IOS, REPO } from "../src/paths";
import { colours, diff } from "../src/render";
import { parsePicture, vectorDrawableToSvg } from "../src/svg";
import { loadTokens } from "../src/tokens";

const t = loadTokens();
const board = path.join(REPO, "apps/web/components/board");
/** The entries of an object literal in the web code. */
const literal = (file: string, name: string) => {
  const body = new RegExp(`${name}[^=]*= \\{([^}]*)\\}`).exec(readFileSync(path.join(board, file), "utf8"))![1]!;
  return Object.fromEntries([...body.matchAll(/(\w+): "(\w+)"/g)].map((m) => [m[1]!, m[2]!]));
};

test("the badges are the web's: BADGE_ICON and BY_COLOR", () => {
  const plain = { ...Object.fromEntries(Object.entries(t.board.badges).flatMap(([n, b]) => (b.file ? [[n, b.file]] : []))), win: t.board.endBadges.win!.file };
  assert.deepEqual(plain, literal("badge-icons.ts", "BADGE_ICON"));
  const byKing = Object.fromEntries(Object.entries(t.board.endBadges).flatMap(([n, b]) => (b.byKing ? [[n, b.file]] : [])));
  assert.deepEqual(byKing, literal("BadgeLayer.tsx", "BY_COLOR"));
  assert.deepEqual(Object.keys(t.board.badges).filter((n) => t.board.badges[n]!.glyph), ["interesting"]);
  assert.equal(badgePictures(t).length, 18);
});

/** What the web shows: the file in a square box. */
const onTheWeb = (source: string) => source.replace('width="100%" height="100%"', 'width="24" height="24"');

test("the pictures of both apps equal the owner's SVG, in colour", async () => {
  for (const { name, source } of badgePictures(t)) {
    const ios = readFileSync(path.join(REPO, IOS, `Resources/Assets.xcassets/${name}.imageset/${name}.svg`), "utf8");
    const android = vectorDrawableToSvg(readFileSync(path.join(REPO, ANDROID, `res/drawable/${name}.xml`), "utf8"));
    for (const size of [16, 24, 96, 384]) {
      const want = await colours(onTheWeb(source), size);
      for (const [platform, svg] of [["iOS", ios], ["Android", android]] as const) {
        const d = diff(want, await colours(svg, size));
        assert.ok(d.max <= 12 && d.mean < 0.15, `${platform} ${name} at ${size}: max ${d.max}, mean ${d.mean.toFixed(3)}`);
      }
    }
  }
});

test("the reader refuses what VectorDrawable cannot show", () => {
  const wrap = (s: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 19">${s}</svg>`;
  for (const [bad, why] of [
    ['<path d="M0 0h1" filter="url(#a)"/>', /filter/], ['<path d="M0 0h1" style="fill:red"/>', /style/], ['<g mask="url(#m)"><path d="M0 0h1"/></g>', /mask/],
    ['<g transform="scale(2)"><path d="M0 0h1"/></g>', /transform/], ['<path d="M0 0h1" fill="url(#g)"/>', /fill/], ["<text>a</text>", /text/], ["<linearGradient/>", /supported/],
  ] as const) assert.throws(() => parsePicture(wrap(bad)), why, bad);
  assert.deepEqual(parsePicture(wrap('<g opacity=".5" fill="#abc"><path d="M0 0h1" opacity="0.5"></path></g>')).fills.map((f) => [f.color, f.alpha]), [["#AABBCC", 0.25]]);
});
