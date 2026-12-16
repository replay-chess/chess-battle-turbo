// Every page's <title> ends "| ReplayChess" (fix-r5 F10; staging 2026-12-16: Puzzles, Weakness profile, the bank
// session "Mistake Bank Drill", Today's Training and the public share page had no suffix).
//
// The root cause: Next applies a title template to the segments BELOW the layout that defines it, and a layout whose
// `title` is a plain string resets the template for everything below it. /train's layout said `title: "Train"`, so every
// /train/** page lost the root's "%s | ReplayChess". This test walks app/ and, for every layout that has pages below it,
// reads its top-level metadata title: it must hand a template on (`{ default, template }`, an `absolute` title, or
// createMetadata(), which does), unless the allow-list says why not. It also pins the root template, createMetadata's
// shape and the share page's hand-written <title> (a route handler, outside Next's metadata).
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, it } from "node:test";
import { TITLE_TEMPLATE, createMetadata } from "@/lib/seo";
import { noticePage } from "./r/[code]/html";
import { joinPageTitle } from "@/features/play/challenge/challenge-copy";

const APP = import.meta.dirname;

/** Layouts allowed to reset the template, with the reason. */
const ALLOW: Record<string, string> = {};

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/** The token before the `{` that opens the object a `title:` key sits in. */
function ownerOf(src: string, at: number): string {
  let depth = 0;
  for (let i = at - 1; i >= 0; i--) {
    const c = src[i];
    if (c === "}") depth++;
    else if (c === "{") {
      if (depth === 0) return src.slice(Math.max(0, i - 40), i).trimEnd();
      depth--;
    }
  }
  return "";
}

/** The top-level metadata titles of a layout's source that reset the template (plain strings or expressions). */
export function resettingTitles(src: string): string[] {
  const bad: string[] = [];
  for (const m of src.matchAll(/\btitle\s*:\s*/g)) {
    const owner = ownerOf(src, m.index!);
    // Keys of nested objects (openGraph, twitter, images…) and createMetadata's own option are not the page title.
    if (/(openGraph|twitter|images|other|appleWebApp)\s*:\s*(\[\s*)?$/.test(owner) || /createMetadata\(\s*$/.test(owner)) continue;
    if (!/(Metadata\s*=|=|return|\(|metadata\s*:)\s*$/.test(owner) && !/\.\.\.[\w.()]+,?\s*$/.test(owner)) continue;
    const rest = src.slice(m.index! + m[0].length);
    if (rest.startsWith("{")) {
      const obj = rest.slice(0, rest.indexOf("}") + 1);
      if (/template\s*:|absolute\s*:/.test(obj)) continue;
    }
    bad.push(rest.split("\n")[0]!.slice(0, 60));
  }
  return bad;
}

describe("page titles keep the site suffix", () => {
  it("the root layout and the site metadata define the template", () => {
    assert.equal(TITLE_TEMPLATE, "%s | ReplayChess");
    for (const f of ["_p11/root.p11-off.tsx", "../lib/seo/site-metadata.ts"]) {
      assert.match(readFileSync(join(APP, f), "utf8"), /template:\s*"%s \| ReplayChess"/, f);
    }
  });

  it("createMetadata hands the template on (its title is the same for its own segment)", () => {
    const meta = createMetadata({ title: "Train", description: "x", path: "/train" });
    assert.deepEqual(meta.title, { default: "Train", template: TITLE_TEMPLATE });
  });

  it("no layout with pages below it resets the template (allow-list with reasons)", () => {
    const files = walk(APP);
    const pages = files.filter((f) => /\/page\.tsx?$/.test(f));
    const offenders: string[] = [];
    for (const layout of files.filter((f) => /\/layout\.tsx?$/.test(f))) {
      const dir = layout.slice(0, layout.lastIndexOf("/"));
      const nested = pages.some((p) => p.startsWith(`${dir}/`) && p.slice(dir.length + 1).includes("/"));
      if (!nested) continue;
      const rel = relative(APP, layout);
      if (ALLOW[rel]) continue;
      const bad = resettingTitles(readFileSync(layout, "utf8"));
      if (bad.length) offenders.push(`${rel}: title: ${bad.join(" | ")}`);
    }
    assert.deepEqual(offenders, []);
  });

  it("the detector catches the regression it guards (a plain layout title) and passes the fixed forms", () => {
    assert.deepEqual(resettingTitles(`export const metadata: Metadata = { title: "Train", robots: {} };`), ['"Train", robots: {} };']);
    assert.deepEqual(resettingTitles(`export const metadata: Metadata = { title: { default: "Train", template: TITLE_TEMPLATE } };`), []);
    assert.deepEqual(resettingTitles(`export const metadata = createMetadata({ title: "Train", description: "d", path: "/t" });`), []);
    assert.deepEqual(resettingTitles(`export const metadata = { openGraph: { title: "x" }, title: { absolute: "A" } };`), []);
    assert.equal(resettingTitles(`export async function generateMetadata() { return { title: name }; }`).length, 1);
  });

  // fix-r6 (staging A11: the join page read "TestPool23 E2E challenges you · ReplayChess"; /train/bank read "Train").
  it("hand-written absolute titles end \"| ReplayChess\", never \"· ReplayChess\"", () => {
    const creator = { displayName: "Martin K" } as Parameters<typeof joinPageTitle>[0]["creator"];
    for (const status of ["open", "expired", "accepted", "cancelled", "declined", "unavailable"] as const) {
      assert.match(joinPageTitle({ creator, status }), / \| ReplayChess$/, status);
    }
    const offenders = walk(APP)
      .concat(walk(join(APP, "../features")))
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
      .filter((f) => /· ReplayChess["`]/.test(readFileSync(f, "utf8")))
      .map((f) => relative(APP, f));
    assert.deepEqual(offenders, []);
  });

  it("the Mistake Bank list has its own title", () => {
    assert.match(readFileSync(join(APP, "(app)/train/bank/(list)/page.tsx"), "utf8"), /title:\s*"Mistake Bank"/);
  });

  it("the public share page (a route handler's own HTML) ends its <title> with the suffix", () => {
    for (const state of ["gone", "not_found"] as const) assert.match(noticePage(state), /<title>[^<]+ \| ReplayChess<\/title>/);
  });
});
