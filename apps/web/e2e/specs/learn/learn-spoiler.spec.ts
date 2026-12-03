// The spoiler rule (phase-08 plan §11, §12.3 `learn-spoiler.spec.ts`; replaces manual check 10): for each active
// practice position, the legend's move — its UCI, its numbered SAN with and without the check sign, and the figurine
// form — never appears before the game ends in:
//   - the public HTML of the catalogue (S1) and the position page (S2), and their RSC payloads (`RSC: 1`);
//   - the CAT-4 / CAT-5 JSON;
//   - the PLAY-1 response and `GET /api/games/<ref>` (member, persona learn-fresh);
//   - any telemetry event captured during the test.
// The plain SAN is checked too where the game's earlier moves do not contain it (KT's 15.Rxd4 is a real earlier move,
// shown in the move list's prefix, so only "24.Rxd4" is the spoiler there). After the game ended, PLAY-4 reveals it.
// Data: the five verified positions B11 wrote from content/positions/sources/*.pgn (FX learn/positions.json).
import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { expect, mergeTests, type Page, type TestInfo } from "@playwright/test";
import { Chess } from "chess.js";
import { refreshSessionClaims, signIn, test as authTest } from "../../fixtures/auth";
import { leasePersona } from "../../fixtures/lease";
import { test as telemetryTest } from "../../fixtures/telemetry";
import { poolEmail, poolSlot } from "../../fixtures/users";

const test = mergeTests(authTest, telemetryTest);
test.describe.configure({ mode: "serial" });

const WEB = process.cwd();
type FxPosition = { slug: string; fen: string; legendMoveUci: string; legendMoveSan: string; practiceOrder: number | null; source: string | null };
const ACTIVE = (JSON.parse(readFileSync(path.join(WEB, "../../packages/chess-fixtures/learn/positions.json"), "utf8")) as { positions: FxPosition[] }).positions.filter(
  (p) => p.source !== null && p.practiceOrder !== null,
);
const FIGURINE: Record<string, string> = { K: "♔", Q: "♕", R: "♖", B: "♗", N: "♘" };

/** The forms of a legend move that must stay hidden, and the plain SAN when the game's earlier moves lack it. */
function spoilers(p: FxPosition): string[] {
  const [, side, , , , full] = p.fen.split(" ");
  const no = `${full}${side === "b" ? "…" : "."}`;
  const bare = p.legendMoveSan.replace(/[+#]$/, "");
  const fig = bare.replace(/^[KQRBN]/, (m) => FIGURINE[m]!);
  const forms = new Set([p.legendMoveUci, `${no}${bare}`, `${no} ${bare}`, `${no}${bare}+`, `${no}${bare}#`, `${no}${fig}`, `${full}...${bare}`]);
  const chess = new Chess();
  chess.loadPgn(readFileSync(path.join(WEB, "content/positions/sources", p.source!), "utf8"));
  const startPly = (Number(full) - 1) * 2 + (side === "b" ? 1 : 0);
  const earlier = chess.history().slice(0, startPly).map((s) => s.replace(/[+#]$/, ""));
  if (!earlier.includes(bare)) {
    forms.add(bare);
    forms.add(fig);
  }
  return [...forms];
}

/**
 * Next's build-asset paths (`/_next/static/chunks/…/page-8b2c3b5b14504dca.js`) end in content hashes: hex that can spell a
 * UCI move ("c3b5") by chance, differently in every build. They carry no position data, so they are left out of the scan.
 */
const BUILD_ASSET = /(?:\/_next\/)?static\/(?:chunks|css|media)\/[^"'\\\s]+/g;

function assertClean(where: string, raw: string, forms: readonly string[]) {
  const text = raw.replace(BUILD_ASSET, "");
  for (const f of forms) expect(text.includes(f), `${where} contains the legend move "${f}"`).toBe(false);
  for (const key of ["legendMoveUci", "legendMoveSan", "legendMateMove"]) expect(text.includes(key), `${where} contains ${key}`).toBe(false);
}

async function lease(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await signIn(page, poolEmail(poolSlot(testInfo.parallelIndex, 0)), "");
  await leasePersona(name, testInfo);
  await refreshSessionClaims(page);
}

test("the five active positions: the public pages, their RSC payloads and CAT-4/CAT-5 carry no legend move", { tag: ["@p8"] }, async ({ request, telemetry }) => {
  test.setTimeout(240_000);
  expect(ACTIVE.map((p) => p.slug).sort()).toEqual(["anderssen-kieseritzky-1851", "byrne-fischer-1956", "kasparov-topalov-1999", "opera-game", "topalov-shirov-1998"]);
  const all = ACTIVE.flatMap((p) => spoilers(p).filter((f) => f.length > 4 || /\d/.test(f)));
  for (const f of ACTIVE.map((p) => p.legendMoveUci)) telemetry.forbid(f);
  const catalogue = await request.get("/legends/positions");
  expect(catalogue.status()).toBe(200);
  const catalogueRsc = await request.get("/legends/positions", { headers: { RSC: "1" } });
  // An absence check only means something on the real payload: a 404/500 body would pass it. So each RSC read must be
  // a 200 that carries the page's own data (every position's slug).
  expect(catalogueRsc.status(), "S1 RSC").toBe(200);
  const catalogueRscText = await catalogueRsc.text();
  for (const p of ACTIVE) expect(catalogueRscText, `S1 RSC lists ${p.slug}`).toContain(p.slug);
  const cat5 = await request.get("/api/positions?collection=legend-practice");
  expect(cat5.status()).toBe(200);
  for (const [where, text] of [["S1 HTML", await catalogue.text()], ["S1 RSC", catalogueRscText], ["CAT-5", await cat5.text()]] as const) {
    // The catalogue lists every position: the numbered forms and UCIs of all five must be absent.
    assertClean(where, text, all.filter((f) => /\d/.test(f)));
  }
  for (const p of ACTIVE) {
    const forms = spoilers(p);
    const html = await request.get(`/legends/positions/${p.slug}`);
    expect(html.status(), p.slug).toBe(200);
    assertClean(`S2 ${p.slug}`, await html.text(), forms.filter((f) => /\d/.test(f)));
    const rsc = await request.get(`/legends/positions/${p.slug}`, { headers: { RSC: "1" } });
    expect(rsc.status(), `S2 RSC ${p.slug}`).toBe(200);
    const rscText = await rsc.text();
    expect(rscText, `S2 RSC ${p.slug} is the position's own payload`).toContain(p.slug);
    assertClean(`S2 RSC ${p.slug}`, rscText, forms.filter((f) => /\d/.test(f)));
    const cat4 = await request.get(`/api/positions/${p.slug}`);
    expect(cat4.status(), p.slug).toBe(200);
    assertClean(`CAT-4 ${p.slug}`, await cat4.text(), forms.filter((f) => /\d/.test(f)));
  }
});

test("PLAY-1 and GET /api/games/<ref> carry no legend move; PLAY-4 reveals it once the game ended", { tag: ["@p8", "@local-only"] }, async ({ page, telemetry }, testInfo) => {
  test.setTimeout(240_000);
  await lease(page, testInfo, "learn-fresh");
  for (const p of ACTIVE) telemetry.forbid(p.legendMoveUci);
  for (const p of ACTIVE) {
    const forms = spoilers(p);
    const created = await page.request.post("/api/games", {
      data: { mode: "LEGEND_BOT", start: { kind: "legend_position", slug: p.slug }, entry: "catalogue" },
      headers: { "Idempotency-Key": randomUUID() },
    });
    expect(created.status(), `${p.slug}: ${await created.text()}`).toBe(201);
    const createdText = await created.text();
    assertClean(`PLAY-1 ${p.slug}`, createdText, forms);
    const ref = (JSON.parse(createdText) as { data: { game: { ref: string } } }).data.game.ref;
    const got = await page.request.get(`/api/games/${ref}`);
    assertClean(`GET /api/games ${p.slug}`, await got.text(), forms);
    const html = await page.request.get(`/game/${ref}`);
    assertClean(`/game HTML ${p.slug}`, await html.text(), forms.filter((f) => /\d/.test(f)));

    // End it (the member resigns before moving): only now may the reveal appear.
    const done = await page.request.post(`/api/games/${ref}/complete`, {
      data: { rev: 0, moves: [], clocksMs: [], result: p.fen.split(" ")[1] === "w" ? "b" : "w", method: "resignation", assists: { hints: 0, undos: 0 }, endedAtClient: Date.now() },
    });
    expect(done.status(), `${p.slug}: ${await done.text()}`).toBe(200);
    const legend = ((await done.json()) as { data: { legend?: { legendMoveSan: string | null } } }).data.legend;
    const [, side, , , , full] = p.fen.split(" ");
    expect(legend?.legendMoveSan, p.slug).toBe(`${full}${side === "b" ? "…" : "."}${p.legendMoveSan}`);
  }
});
