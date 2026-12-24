import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { pascal } from "../src/emit/common";
import { assetName, iconAssets, loadIconMap, ROOT, WEIGHTS } from "../src/icons";
import { ANDROID, IOS, KOTLIN_PACKAGE, REPO } from "../src/paths";
import { alpha, diff } from "../src/render";
import { formatPath, parsePath, parsePathLikeAndroid, parseSvg, vectorDrawableToSvg } from "../src/svg";

const map = loadIconMap();
const assets = iconAssets(map);
const iosFile = (name: string) => path.join(REPO, IOS, `Resources/Assets.xcassets/${name}.imageset/${name}.svg`);
const androidFile = (name: string) => path.join(REPO, ANDROID, `res/drawable/${name}.xml`);

test("every icon of map.json is in both apps", () => {
  const swift = readFileSync(path.join(REPO, IOS, "Generated/RCIcon.swift"), "utf8");
  const kotlin = readFileSync(path.join(REPO, ANDROID, `kotlin/${KOTLIN_PACKAGE.replaceAll(".", "/")}/generated/RcIcon.kt`), "utf8");
  for (const [name, icon] of Object.entries(map.icons)) {
    assert.match(swift, new RegExp(`^  case ${name}$`, "m"), name);
    assert.match(kotlin, new RegExp(`^    ${pascal(name)}\\(listOf\\(`, "m"), name);
    for (const w of icon.weights) {
      const asset = assetName(icon.file, w);
      assert.ok(existsSync(iosFile(asset)), `iOS ${asset}`);
      assert.ok(existsSync(androidFile(asset)), `Android ${asset}`);
      assert.ok(kotlin.includes(`R.drawable.${asset}`), `Kotlin ${asset}`);
    }
  }
});

test("no unused icon file, and Lucide is the version of apps/web", () => {
  const used = new Set(Object.values(map.icons).map((i) => i.file));
  for (const folder of ["lucide", "app"])
    for (const f of readdirSync(path.join(ROOT, "icons", folder))) if (f.endsWith(".svg")) assert.ok(used.has(`${folder}/${f}`), `${folder}/${f} is not in map.json`);
  const web = JSON.parse(readFileSync(path.join(REPO, "apps/web/package.json"), "utf8")) as { dependencies: Record<string, string> };
  assert.equal(web.dependencies["lucide-react"]!.replace(/^\^/, ""), map.sources.lucide!.version);
});

test("the pictures of both apps equal the source SVG", async () => {
  for (const { name, file, weight } of assets) {
    const source = readFileSync(path.join(ROOT, "icons", file), "utf8").replace('stroke-width="2"', `stroke-width="${WEIGHTS[weight]}"`);
    for (const size of [24, 96]) {
      const want = await alpha(source, size);
      for (const [platform, svg] of [["iOS", readFileSync(iosFile(name), "utf8")], ["Android", vectorDrawableToSvg(readFileSync(androidFile(name), "utf8"))]] as const) {
        const d = diff(want, await alpha(svg, size));
        assert.ok(d.ink > 0.03, `${name}: the source is empty`);
        // Circles become two arcs, so an edge pixel may differ by a few steps.
        assert.ok(d.max <= 16 && d.mean < 0.1, `${platform} ${name} at ${size}: max ${d.max}, mean ${d.mean.toFixed(3)}`);
      }
    }
  }
});

test("the picture comparison notices a wrong picture", async () => {
  const [a, b] = [assets.find((x) => x.name === "rc_ic_chevron_left")!, assets.find((x) => x.name === "rc_ic_chevron_right")!];
  const d = diff(await alpha(readFileSync(iosFile(a.name), "utf8"), 24), await alpha(readFileSync(iosFile(b.name), "utf8"), 24));
  assert.ok(d.max > 200 && d.mean > 1);
});

test("Android reads our paths as SVG does", () => {
  const compact = "M12 2a1 1 0 011 1l-.5.5";
  assert.notDeepEqual(parsePathLikeAndroid(compact), parsePath(compact), "the reason the converter writes separators");
  assert.deepEqual(parsePathLikeAndroid(formatPath(parsePath(compact))), parsePath(compact));
  for (const { name } of assets)
    for (const [, d] of readFileSync(androidFile(name), "utf8").matchAll(/pathData="([^"]*)"/g)) assert.deepEqual(parsePathLikeAndroid(d!), parsePath(d!), name);
});

test("strokes stay strokes with round caps and joins", () => {
  for (const { name, icon } of assets) {
    const xml = readFileSync(androidFile(name), "utf8");
    const count = (s: string) => xml.split(s).length - 1;
    const n = icon.stroke ? icon.shapes.length : 0;
    assert.equal(count('strokeLineCap="round"'), n, name);
    assert.equal(count('strokeLineJoin="round"'), n, name);
    assert.equal(count("fillColor="), icon.stroke ? 0 : icon.shapes.length, name);
    if (icon.stroke) assert.equal(count(`strokeWidth="${icon.stroke.width}"`), n, name);
  }
});

test("the converter refuses what it cannot draw", () => {
  const wrap = (s: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="currentColor">${s}</svg>`;
  assert.throws(() => parseSvg(wrap('<path d="M0 0h1" transform="rotate(3)"/>')), /transform/);
  assert.throws(() => parseSvg(wrap("<text>a</text>")), /unread/);
  assert.throws(() => parsePath("M0 0 X 3"), /unknown command/);
  assert.throws(() => parsePath("L1 1"), /start with a move/);
});
