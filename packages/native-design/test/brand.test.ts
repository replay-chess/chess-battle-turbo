import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { brandAsset, brandPictures, loadBrand, SPLASH } from "../src/brand";
import { ANDROID, IOS, IOS_LAUNCH, REPO, ROOT } from "../src/paths";
import { alpha, colours, diff } from "../src/render";
import { parsePicture, vectorDrawableToSvg } from "../src/svg";
import { loadTokens } from "../src/tokens";

const brand = loadBrand();
const read = (...at: string[]) => readFileSync(path.join(REPO, ...at), "utf8");
const drawable = (file: string) => vectorDrawableToSvg(read(ANDROID, "res", file));
/** The picture helpers draw what is 24 by 24. */
const as24 = (svg: string) => svg.replace(/width="\d+" height="\d+"/, 'width="24" height="24"');

test("the logo of both apps equals its source, gradients included", async () => {
  const all = brandPictures(brand);
  assert.deepEqual(all.map((p) => p.name), ["brand_full_light", "brand_full_dark", "brand_mono", "brand_small", "brand_glyph"]);
  for (const { mark, name, theme, source } of all) {
    const pictures = [
      ["iOS", read(IOS, `Resources/Assets.xcassets/${brandAsset(mark)}.imageset/${name}.svg`)],
      ["Android", drawable(`drawable/${name}.xml`)],
      ...(theme && mark === "full" ? [["launch", read(IOS_LAUNCH, `LaunchMark_${theme}.svg`)]] : []),
    ] as [string, string][];
    for (const size of [15, 45, 96, 396]) {
      const want = await colours(as24(source), size);
      for (const [where, svg] of pictures) {
        const d = diff(want, await colours(as24(svg), size));
        assert.ok(d.max <= 12 && d.mean < 0.15, `${where} ${name} at ${size}: max ${d.max}, mean ${d.mean.toFixed(3)}`);
      }
    }
  }
});

test("every file is in brand.json, the picture of the web is gone, and the drawings say where they come from", () => {
  const named = Object.values(brand.marks).flatMap(({ files }) => (typeof files === "string" ? [files] : [files.light, files.dark]));
  assert.deepEqual(readdirSync(path.join(ROOT, "brand")).filter((f) => f.endsWith(".svg")).sort(), named.sort());
  assert.ok(!existsSync(path.join(REPO, ANDROID, "res/drawable-xxhdpi/brand_mark.png")));
  assert.match(readFileSync(path.join(ROOT, "brand/brand.json"), "utf8"), /marks\.py/);
});

test("Android's splash icon: the full mark, whole inside the circle that every phone shows", async () => {
  const N = SPLASH.canvas * 2;
  for (const [dir, theme] of [["drawable", "light"], ["drawable-night", "dark"]] as const) {
    const svg = drawable(`${dir}/brand_splash.xml`);
    const a = await alpha(svg, N);
    let reach = 0;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (a[y * N + x]! > 8) reach = Math.max(reach, Math.hypot(x + 0.5 - N / 2, y + 0.5 - N / 2));
    assert.ok(reach > SPLASH.canvas * 0.5 && reach < SPLASH.circle - 8, `${theme}: reaches ${reach / 2} dp of ${SPLASH.circle / 2}`);
    const side = brand.launch.size * 2;
    const at = (N - side) / 2;
    const middle = await sharp(Buffer.from(svg), { density: (72 * N) / 24 }).resize(N, N).extract({ left: at, top: at, width: side, height: side }).flatten({ background: "#FFFFFF" }).removeAlpha().raw().toBuffer();
    const source = brandPictures(brand).find((p) => p.theme === theme)!.source;
    const want = await sharp(Buffer.from(as24(source)), { density: (72 * side) / 24 }).resize(side, side).flatten({ background: "#FFFFFF" }).removeAlpha().raw().toBuffer();
    const d = diff(want, middle);
    assert.ok(d.max <= 40 && d.mean < 0.4, `${theme}: max ${d.max}, mean ${d.mean.toFixed(3)}`);
  }
});

test("the logo in the top bar is as large as the web's", async () => {
  const { brandBar, brandBarSlot } = loadTokens().size as Record<string, { value: number }>;
  const S = 2000;
  const height = (a: Buffer) => {
    const rows = Array.from({ length: S }, (_, y) => a.subarray(y * S, (y + 1) * S).some((v) => v > 50));
    return (rows.lastIndexOf(true) - rows.indexOf(true) + 1) / S;
  };
  const web = await sharp(path.join(REPO, "apps/web/public/chess-logo-bnw.png")).resize(S, S).ensureAlpha().extractChannel(3).raw().toBuffer();
  const ours = await alpha(drawable("drawable/brand_small.xml"), S);
  const [w, o] = [height(web) * brandBarSlot!.value, height(ours) * brandBar!.value];
  assert.ok(Math.abs(w - o) < 0.4, `web ${w.toFixed(2)}, apps ${o.toFixed(2)}`);
});

test("gradients: only the simple linear ones", () => {
  const wrap = (s: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">${s}</svg>`;
  const line = (extra = "") => `<defs><linearGradient id="a" gradientUnits="userSpaceOnUse" x1="0" y1="1" x2="2" y2="3"${extra}><stop offset="0" stop-color="#abc"/><stop offset="1" stop-color="#000000"/></linearGradient></defs>`;
  const shape = '<path d="M0 0h1" fill="url(#a)"/>';
  const [f] = parsePicture(wrap(line() + shape)).fills;
  assert.deepEqual(f!.gradient, { x1: 0, y1: 1, x2: 2, y2: 3, stops: [{ offset: 0, color: "#AABBCC" }, { offset: 1, color: "#000000" }] });
  assert.throws(() => parsePicture(wrap(line(' gradientTransform="rotate(3)"') + shape)), /linearGradient/);
  assert.throws(() => parsePicture(wrap(shape + line())), /fill/);
  assert.throws(() => parsePicture(wrap(line().replace('stop-color="#abc"', 'stop-color="red"') + shape)), /stop/);
  assert.throws(() => parsePicture(wrap("<radialGradient/>")), /supported/);
});
