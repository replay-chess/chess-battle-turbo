// The gate: `raws` before a build, `finished` after it. A "fail" stops the upload, a "look" is for a person.
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { findRaw, isStandin, sha, type Manifest } from "./build";
import { sharp } from "./env";
import { read, type Line } from "./ocr";
import { crispness, grey, rgb, statusBar } from "./pixels";
import { ADDED_FAIL, EXPECT, RAW_FAIL, RAW_LOOK } from "./rules";
import { visibleShare } from "./template";
import { APP_BG, DEVICES, FEATURE, outName, rawNames, shotsOf, STATUS_TIME, type Device, type PlatformId, type Shot } from "./spec";

export interface Finding { level: "fail" | "look"; where: string; what: string }

/** Real screenshots measure .68 to .77, the same enlarged by 11 % at most .61, web captures enlarged by 55 % about .52. */
const CRISP_RAW = 0.63;
const CRISP_DONE = 0.58;

/** Height of the status bar in points, a little more than the system's own. */
const statusHeight = (d: Device): number => (d.frame === "phone" ? 58 : d.frame === "tablet" ? 21 : 24);
const near = (a: number[], hex: string): boolean => [0, 1, 2].every((i) => Math.abs(a[i]! - parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16)) <= 6);
const letters = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const quote = (l: string): string => `"${l.length > 60 ? `${l.slice(0, 57)}…` : l}"`;

export async function checkRaws(platform: PlatformId, input: string, allowStandins: boolean, only?: string): Promise<Finding[]> {
  const out: Finding[] = [];
  const standins = isStandin(input);
  if (standins) out.push({ level: allowStandins ? "look" : "fail", where: input, what: "these are stand-ins, not screenshots of the app" });
  const jobs: { d: Device; s: Shot; file: string; where: string }[] = [];
  for (const d of DEVICES[platform]) {
    if (only && only !== d.id) continue;
    for (const s of shotsOf(d)) {
      const file = findRaw(input, d, s);
      const where = `${d.id}/${rawNames(s)[0]}`;
      if (!file) out.push({ level: "fail", where, what: "missing" });
      else jobs.push({ d, s, file, where });
    }
  }
  const texts = read(jobs.map((j) => j.file));
  const known = new Map<string, string>();
  for (const [i, { d, s, file, where }] of jobs.entries()) {
    const lines = texts[i]!;
    const fail = (what: string, level: Finding["level"] = "fail") => out.push({ level, where, what });
    const bytes = readFileSync(file);
    const twin = known.get(sha(bytes));
    if (twin) fail(`the same file as ${twin}`);
    known.set(sha(bytes), where);

    const m = await sharp(bytes).metadata();
    if (m.width !== d.width || m.height !== d.height) {
      fail(`is ${m.width} × ${m.height}, must be ${d.width} × ${d.height}`);
      continue; // everything below depends on the size
    }
    const crisp = crispness(await grey(bytes));
    if (crisp !== null && crisp < CRISP_RAW) fail(`is blurry, as if enlarged (sharpness ${crisp.toFixed(2)}, at least ${CRISP_RAW})`, standins && allowStandins ? "look" : "fail");

    const scale = d.width / d.points;
    const strip = Math.round(statusHeight(d) * scale);
    const top = lines.filter((l) => l.y + l.h / 2 < strip && l.x < d.width * 0.5);
    const clock = top.find((l) => /\d:\d\d/.test(l.text));
    if (!clock) fail("no clock found in the status bar");
    else if (!clock.text.trim().startsWith(STATUS_TIME)) fail(`the clock says ${quote(clock.text)}, must be ${STATUS_TIME}`);
    const end = Math.max(0, ...top.filter((l) => l === clock).map((l) => l.x + l.w));
    const bar = statusBar(await rgb(bytes, { left: 0, top: 0, width: d.width, height: strip }), end + 6 * scale, d.frame === "tablet");
    for (const p of bar.problems) fail(`status bar: ${p}`);
    if (d.frame === "tablet" && clock && /replaychess/i.test(clock.text)) fail("the app runs in a window (its name is in the status bar); choose Full Screen Apps in Settings → Multitasking & Gestures", "look");
    if (!near(bar.bg, APP_BG[s.screen])) fail(`is not in ${s.screen} appearance (the page is rgb ${bar.bg.join(" ")}, must be ${APP_BG[s.screen]})`, standins && allowStandins ? "look" : "fail");

    const body = lines.filter((l) => !top.includes(l) && l.conf > 0.4);
    if (body.reduce((n, l) => n + l.text.length, 0) < 40) fail("is almost empty: loading or not built");
    const want = EXPECT[s.n]!;
    const found = body.filter((l) => want.text.test(l.text));
    const shown = found.filter((l) => l.y + l.h < d.height * visibleShare(d, s));
    if (found.length < want.times) fail(`does not look like shot ${s.n}: ${want.what} not found`);
    else if (shown.length < want.times) fail(`${want.what} would be cut off: only the top ${Math.round(visibleShare(d, s) * 100)} % of the screen is in the picture`);
    for (const l of body) {
      for (const r of RAW_FAIL) if (r.test.test(l.text)) fail(`${r.why}: ${quote(l.text)}`);
      for (const r of RAW_LOOK) if (r.test.test(l.text)) fail(`${r.why}: ${quote(l.text)}`, "look");
    }
  }
  return out;
}

async function file(where: string, f: string, w: number, h: number, max: number, out: Finding[]): Promise<boolean> {
  if (!existsSync(f)) { out.push({ level: "fail", where, what: "missing" }); return false; }
  const m = await sharp(f).metadata();
  const fail = (what: string) => out.push({ level: "fail", where, what });
  if (m.width !== w || m.height !== h) fail(`is ${m.width} × ${m.height}, must be ${w} × ${h}`);
  if (m.format !== "png") fail(`is ${m.format}, must be PNG`);
  if (m.hasAlpha || m.channels !== 3) fail("has an alpha channel");
  if (m.space !== "srgb" || m.depth !== "uchar") fail(`is ${m.space} ${m.depth}, must be 8-bit sRGB`);
  if (!m.icc?.toString("latin1").replaceAll("\0", "").includes("sRGB")) fail("has no sRGB profile inside");
  if (statSync(f).size > max) fail(`is ${(statSync(f).size / 1048576).toFixed(1)} MB, at most ${max / 1048576} MB`);
  return m.width === w && m.height === h;
}

/** The words that this tool put on the picture: read back from the finished file and compared with the plan. */
function words(where: string, expected: string[], lines: Line[], safe: { x0: number; y0: number; x1: number; y1: number }, out: Finding[]): void {
  const fail = (what: string) => out.push({ level: "fail", where, what });
  const seen = letters(lines.map((l) => l.text).join(" "));
  let from = 0; // in order, so that "Coaching" on the small line does not count as the headline's "Coach"
  for (const e of expected) {
    const at = seen.indexOf(letters(e), from);
    if (at < 0) fail(`${quote(e)} cannot be read on the picture (covered or cut?)`);
    else from = at + letters(e).length;
    for (const r of ADDED_FAIL) if (r.test.test(e)) fail(`${r.why}: ${quote(e)}`);
  }
  for (const l of lines) {
    if (l.conf < 0.5) continue;
    if (l.x < safe.x0 || l.y < safe.y0 || l.x + l.w > safe.x1 || l.y + l.h > safe.y1) fail(`text outside the safe area: ${quote(l.text)}`);
  }
}

export async function checkFinished(platform: PlatformId, output: string, input: string | null, allowStandins: boolean): Promise<Finding[]> {
  const out: Finding[] = [];
  const mf = path.join(output, "build.json");
  if (!existsSync(mf)) return [{ level: "fail", where: output, what: "no build.json: run `store-shots build` first" }];
  const m = JSON.parse(readFileSync(mf, "utf8")) as Manifest;
  if (m.platform !== platform) out.push({ level: "fail", where: mf, what: `is for ${m.platform}` });
  if (m.standins) out.push({ level: allowStandins ? "look" : "fail", where: output, what: "made from stand-ins, not from screenshots of the app" });

  for (const d of DEVICES[platform]) {
    const files = shotsOf(d).map((s) => path.join(output, d.id, outName(s)));
    const texts = d.layout === "store" ? read(files.filter(existsSync)) : [];
    let t = 0;
    for (const [i, s] of shotsOf(d).entries()) {
      const where = `${d.id}/${outName(s)}`;
      const fail = (what: string) => out.push({ level: "fail", where, what });
      const ok = await file(where, files[i]!, d.width, d.height, d.maxBytes, out);
      const lines = d.layout === "store" && existsSync(files[i]!) ? texts[t++]! : [];
      const e = m.entries.find((x) => x.device === d.id && x.shot === s.n);
      if (!ok) continue;
      if (!e) { fail("is not in build.json"); continue; }
      const bytes = readFileSync(files[i]!);
      if (sha(bytes) !== e.sha) fail("was changed after the build");
      if (input) {
        const raw = findRaw(input, d, s);
        if (raw && sha(readFileSync(raw)) !== e.rawSha) fail("is older than its raw shot: build again");
      }
      if (e.scale > 1 || e.artScale > 1) fail(`something was enlarged (screen × ${e.scale.toFixed(2)}, 3D × ${e.artScale.toFixed(2)})`);
      const sc = e.screen!;
      const crisp = crispness(await grey(bytes, { left: Math.round(sc.x), top: Math.round(sc.y), width: Math.round(sc.w), height: Math.round(sc.h) }));
      if (crisp !== null && crisp < CRISP_DONE) out.push({ level: m.standins && allowStandins ? "look" : "fail", where, what: `the screen is blurry (sharpness ${crisp.toFixed(2)}, at least ${CRISP_DONE})` });
      if (d.layout === "raw") continue;

      const side = d.width * 0.05;
      const head = lines.filter((l) => l.y + l.h < sc.y);
      words(where, [...e.text.map((x) => x.text)], head, { x0: side, y0: d.width * 0.04, x1: d.width - side, y1: sc.y }, out);
      if (letters(e.text.filter((x) => x.text !== s.note).map((x) => x.text).join(" ")) !== letters(s.caption)) fail(`the lines do not make the caption ${quote(s.caption)}`);
      if (e.gap !== null && e.gap < d.width * 0.008) fail(`the 3D object is only ${Math.round(e.gap)} px from the text`);
      const area = (Math.max(...e.text.map((x) => x.x + x.w)) - Math.min(...e.text.map((x) => x.x))) * (Math.max(...e.text.map((x) => x.y + x.h)) - Math.min(...e.text.map((x) => x.y)));
      const share = area / (d.width * d.height);
      if (platform === "android" && share > 0.2) fail(`the text takes ${(share * 100).toFixed(0)} % of the picture, Google allows 20 %`);
    }
  }
  if (platform === "android") {
    const f = path.join(output, FEATURE.file);
    if (await file(FEATURE.file, f, FEATURE.width, FEATURE.height, FEATURE.maxBytes, out)) {
      const lines = read([f])[0]!;
      words(FEATURE.file, [FEATURE.name], lines.filter((l) => l.conf > 0.8), { x0: 154, y0: 40, x1: 870, y1: 460 }, out);
    }
  }
  return out;
}
