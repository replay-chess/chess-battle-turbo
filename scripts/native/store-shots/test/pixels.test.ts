import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkFinished, checkRaws } from "../src/check";
import { sharp } from "../src/env";
import { crispness, grey, rgb, statusBar } from "../src/pixels";

const W = 1206;
const H = 174;
interface Bar { ink: string; bg: string; faint?: number; battery?: string; level?: number; wave?: number; extra?: string }
/** A status bar in the usual arrangement, drawn from plain shapes. */
const bar = (b: Bar): Buffer => {
  const bars = [0, 1, 2, 3].map((i) => `<rect x="${880 + i * 15}" y="${108 - 12 - i * 8}" width="10" height="${12 + i * 8}" fill="${b.ink}" opacity="${b.faint !== undefined && i >= b.faint ? 0.3 : 1}"/>`).join("");
  const wifi = `<path d="M960 84a38 38 0 0 1 48 0l-5 7a30 30 0 0 0 -38 0z" fill="${b.ink}" opacity="${b.wave ?? 1}"/><circle cx="984" cy="103" r="6" fill="${b.ink}"/><path d="M970 94a24 24 0 0 1 28 0l-5 6a16 16 0 0 0 -18 0z" fill="${b.ink}"/>`;
  const battery = `<rect x="1030" y="72" width="78" height="37" rx="10" fill="${b.ink}" opacity=".35"/><rect x="1030" y="72" width="${78 * (b.level ?? 1)}" height="37" rx="10" fill="${b.battery ?? b.ink}"/>`;
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="100%" height="100%" fill="${b.bg}"/>${bars}${wifi}${battery}${b.extra ?? ""}</svg>`);
};
const problems = async (b: Bar): Promise<string> => statusBar(await rgb(bar(b)), 300, false).problems.join("; ");

test("a full status bar passes, light and dark", async () => {
  assert.equal(await problems({ ink: "#000", bg: "#FAF9F6" }), "");
  assert.equal(await problems({ ink: "#fff", bg: "#000" }), "");
});

test("weak signal, a coloured or empty battery and a notification are found", async () => {
  const dark = { ink: "#fff", bg: "#000" };
  assert.match(await problems({ ...dark, faint: 2 }), /signal is not full \(bar 3/);
  assert.match(await problems({ ...dark, wave: 0.3 }), /Wi-Fi is not full/);
  assert.match(await problems({ ...dark, battery: "#34C759" }), /has a colour/);
  assert.match(await problems({ ...dark, level: 0.5 }), /battery is not full/);
  assert.match(await problems({ ...dark, extra: '<circle cx="420" cy="90" r="16" fill="#fff"/>' }), /beside the clock/);
});

test("an enlarged picture measures softer than the original", async () => {
  const words = Array.from({ length: 14 }, (_, i) => `<text x="20" y="${50 + i * 40}" font-family="Helvetica" font-size="${22 + (i % 4) * 4}" fill="#111">The rook on f1 sees the bishop on f5, move ${i}</text>`).join("");
  const sharpOne = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="620"><rect width="100%" height="100%" fill="#fff"/>${words}</svg>`)).png().toBuffer();
  const soft = await sharp(await sharp(sharpOne).resize(560).png().toBuffer()).resize(800).png().toBuffer();
  const [a, b] = [crispness(await grey(sharpOne))!, crispness(await grey(soft))!];
  assert.ok(a > 0.63 && b < 0.63, `${a} and ${b}`);
});

test("an empty folder fails: every shot missing, nothing built", async () => {
  const empty = mkdtempSync(path.join(tmpdir(), "store-shots-"));
  assert.equal((await checkRaws("ios", empty, false)).filter((f) => f.level === "fail" && f.what === "missing").length, 23);
  assert.equal((await checkRaws("android", empty, false)).filter((f) => f.level === "fail" && f.what === "missing").length, 22);
  assert.match((await checkFinished("ios", empty, null, false))[0]!.what, /no build\.json/);
});
