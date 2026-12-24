import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { DENSITIES, findAssets, loadArt, loadSounds, PIECES } from "../src/assets";
import { loadFonts, readFontInfo } from "../src/fonts";
import { REPO, ROOT } from "../src/paths";
import { readPng } from "../src/png";
import { loadTokens } from "../src/tokens";

const read = (f: string) => readFileSync(path.join(ROOT, f));

test("font names and files are what fonts.json says", () => {
  const fonts = loadFonts();
  for (const f of Object.values(fonts.families)) {
    assert.match(read(`fonts/${f.licenceFile}`).toString(), /SIL OPEN FONT LICENSE Version 1\.1/);
    for (const face of f.faces) {
      const info = readFontInfo(path.join(ROOT, "fonts", face.file));
      assert.equal(info.postScript, face.postScript);
      assert.equal(info.family, f.family);
      assert.equal(info.fullName, face.fullName);
      assert.equal(info.weight, face.weight);
      assert.equal(info.lineHeight, 1.3, "RCType.naturalLineHeight");
      assert.equal(createHash("sha256").update(read(`fonts/${face.file}`)).digest("hex"), fonts.sha256[face.file]);
    }
  }
});

test("every text style has its faces, and the serif has one weight", () => {
  const fonts = loadFonts();
  const { rules, styles } = loadTokens().typography;
  for (const [name, s] of Object.entries(styles)) {
    const weights = [s.weight, rules.boldTextWeights[s.font]?.[String(s.weight)] ?? s.weight];
    for (const w of weights) assert.ok(fonts.families[s.font].faces.some((f) => f.weight === w && !f.italic), `${name} ${w}`);
    if (s.font === "serif") assert.equal(s.weight, 400, name);
    if (s.fluid) assert.ok(Math.abs(Math.min(s.fluid.max, Math.max(s.fluid.min, rules.referenceHeight * s.fluid.ofHeight)) - s.size) < 0.05, `${name}: size is the value at the reference height`);
  }
});

/** Alpha and grey of a picture on a mid background, scaled to `size`. */
const grey = async (file: string, size: number) => sharp(file).resize(size, size, { kernel: "lanczos3" }).ensureAlpha().raw().toBuffer();

test("pieces: all twelve are the owner's pictures from the web, at least as large, in one size", async () => {
  const found = findAssets();
  assert.equal(found.pieces.size, 12);
  assert.ok(found.piecePixels >= 150);
  for (const p of PIECES) {
    const file = `${p.toLowerCase()}.png`;
    const web = path.join(REPO, "apps/web/public/chess-icons", file);
    const { width } = readPng(web);
    const [a, b] = await Promise.all([grey(web, width), grey(path.join(ROOT, "pieces/png", file), width)]);
    let both = 0;
    let either = 0;
    let off = 0;
    for (let i = 0; i < a.length; i += 4) {
      const [x, y] = [a[i + 3]! >= 128, b[i + 3]! >= 128];
      if (x || y) either++;
      if (x && y) {
        both++;
        off += (Math.abs(a[i]! - b[i]!) + Math.abs(a[i + 1]! - b[i + 1]!) + Math.abs(a[i + 2]! - b[i + 2]!)) / 3;
      }
    }
    assert.ok(both / either > 0.97, `${p}: outline differs from the web picture (overlap ${(both / either).toFixed(3)})`);
    assert.ok(off / both < 12, `${p}: colours differ from the web picture (${(off / both).toFixed(1)} of 255)`);
  }
});

test("sounds: every file of the list is there in the right format", () => {
  for (const f of Object.values(loadSounds().sounds).flatMap((s) => s.files)) {
    assert.equal(read(`sounds/caf/${f}.caf`).toString("latin1", 0, 4), "caff", f);
    const ogg = read(`sounds/ogg/${f}.ogg`);
    assert.equal(ogg.toString("latin1", 0, 4), "OggS", f);
    const head = ogg.indexOf("OpusHead");
    assert.ok(head > 0 && head < 64, `${f}.ogg is not Opus`);
    assert.equal(ogg[head + 9], 1, `${f}.ogg is not mono`);
    assert.equal(read(`sounds/wav/${f}.wav`).toString("latin1", 0, 4), "RIFF", f);
  }
});

test("missing and half-delivered assets are listed, not fatal; pieces of any size are accepted", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rc-assets-"));
  try {
    const none = findAssets(dir);
    const ids = Object.keys(loadArt().art).length;
    assert.equal(none.missing.length, ids * (6 + 2 * DENSITIES.length) + 15 * 2 + 12);
    const put = (f: string) => {
      mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      writeFileSync(path.join(dir, f), "x");
    };
    for (const theme of ["light", "dark"]) for (const s of ["", "@2x", "@3x"]) put(`art/ios/art_empty-games_${theme}${s}.png`);
    for (const theme of ["light", "dark"]) for (const d of DENSITIES) put(`art/android/drawable-${d}/art_empty_games_${theme}.webp`);
    put("art/ios/art_offline_light.png");
    put("sounds/caf/move-1.caf");
    const some = findAssets(dir);
    assert.deepEqual([...some.art.ios], ["empty-games"]);
    assert.deepEqual([...some.art.android], ["empty-games"]);
    assert.equal(some.copies.artIos[0]!.to, "art_empty_games_light.png");
    assert.ok(some.missing.includes("art/ios/art_offline_dark.png"));
    assert.deepEqual([...some.sounds.ios], ["move-1"]);
    assert.equal(some.pieces.size, 0);
    const png = async (name: string, width: number, height: number, alpha: boolean) => {
      mkdirSync(path.join(dir, "pieces/png"), { recursive: true });
      await sharp({ create: { width, height, channels: alpha ? 4 : 3, background: "#ffffff" } }).png().toFile(path.join(dir, `pieces/png/${name}.png`));
    };
    await png("wk", 512, 512, true);
    assert.deepEqual([findAssets(dir).piecePixels, [...findAssets(dir).pieces]], [512, ["wK"]]);
    await png("wq", 150, 150, true);
    assert.throws(() => findAssets(dir), /use one size/);
    await png("wq", 512, 500, true);
    assert.throws(() => findAssets(dir), /square/);
    await png("wq", 512, 512, false);
    assert.throws(() => findAssets(dir), /transparent/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
