// The game screen of a tournament game (phase-12 plan §12.3 `game-strip.spec.ts`, §4.6, §4.7, §5.5; boards
// V4TournamentGame `tournament` and V4TournamentGameOver `over_tournament`), on a real arena:
//   - the leased `p12-admin` (local users.role ADMIN) creates an arena through ADM-8b; members K and L join through
//     TOU-4a; the admin starts it (TOU-9a); both press Find Match on /t/<slug> (P12-D's socket, `TOURNAMENT_ENGINE=on`
//     in the e2e socket) → paired → the game page;
//   - the strip: header "Arena · 5+3", "<arena name>" over "m:ss LEFT · YOU'RE 1ST · 0 PTS" (every player has a place,
//     0 points before a first scored game: verify-1 UI finding 4) and [Standings] → /t/<slug>; the
//     board and the strip fit the viewport (desktop 1440 × 900 and 80/125/150 % zoom equivalents, iPad landscape and
//     portrait, iPhone, Android: no page scroll, the board box inside the viewport, the strip's target ≥ 44 px; phones
//     read "m:ss · …" on one line);
//   - one player resigns → the result card's tournament line ("+2 points · 1st of 2 · … left in the arena" / "0 points
//     · 2nd of 2 · …") equals the players' game_players rows; Find Match and Back to Arena, no Rematch; a reload keeps
//     the line (the snapshot's game_players values);
//   - Find Match from the card → /t/<slug> in `searching`; the other player's Find Match pairs them again;
//   - TH-1 moves the arena's end to now: the strip reads "ARENA CLOSED · THIS GAME STILL COUNTS"; the game is
//     finished → no Find Match on the card; the arena is finalized → [See Results] → /t/<slug>/results.
// Data: rc-p12 `replay` (P8's PUBLISHED positions), the leased p12-admin, members K and L. Telemetry from the sink.
// Every tournament this spec creates is deleted with its games by TH-2. Screenshots to $E2E_REVIEW_DIR when set.
import AxeBuilder from "@axe-core/playwright";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { mergeTests, type APIRequestContext, type Page } from "@playwright/test";
import { Chess } from "chess.js";
import { byColor, expect, playLine, test as gameTest, type Seat } from "../../fixtures/games";
import { test as leaseTest } from "../../fixtures/lease";
import { signInAdmin, withE2eDb } from "../admin/_admin";

const test = mergeTests(gameTest, leaseTest);
test.describe.configure({ mode: "serial" });

const made: string[] = [];
const TOKEN = () => process.env.E2E_TEST_TOKEN ?? "";

test.afterEach(async ({ request }) => {
  while (made.length) {
    const slug = made.pop()!;
    const res = await request.delete(`/api/test/tournaments/${encodeURIComponent(slug)}`, { headers: { "x-e2e-token": TOKEN() } });
    expect(res.status(), `TH-2 removes ${slug}`).toBeLessThan(300);
  }
});

async function publishedRef(): Promise<string> {
  return withE2eDb(async (db) => {
    const rows = await db.$queryRawUnsafe<{ ref: string }[]>(
      `SELECT "referenceId" AS ref FROM chess_positions WHERE status = 'PUBLISHED' AND title IS NOT NULL ORDER BY id LIMIT 1`,
    );
    expect(rows.length, "a PUBLISHED position (P8 catalogue)").toBe(1);
    return rows[0]!.ref;
  });
}

async function liveGameRef(slug: string, exclude: readonly string[] = []): Promise<string> {
  let ref: string | null = null;
  await expect
    .poll(
      async () => {
        ref = await withE2eDb(async (db) => {
          const rows = await db.$queryRawUnsafe<{ ref: string }[]>(
            `SELECT g."referenceId" AS ref FROM games g JOIN tournaments t ON t.id = g."tournamentId"
              WHERE t.slug = $1 AND g.status = 'IN_PROGRESS' AND NOT (g."referenceId" = ANY($2::text[]))
              ORDER BY g.id DESC LIMIT 1`,
            slug,
            [...exclude],
          );
          return rows[0]?.ref ?? null;
        });
        return ref;
      },
      { timeout: 60_000, message: "INT-10 created the pairing's game" },
    )
    .not.toBeNull();
  return ref!;
}

async function gamePoints(gameRef: string): Promise<Record<string, { points: number | null; fire: boolean }>> {
  return withE2eDb(async (db) => {
    const rows = await db.$queryRawUnsafe<{ ref: string; points: number | null; fire: boolean }[]>(
      `SELECT u."referenceId" AS ref, gp."tournamentPoints"::int AS points, gp."tournamentFire" AS fire
         FROM game_players gp JOIN games g ON g.id = gp."gameId" JOIN users u ON u.id = gp."userId" WHERE g."referenceId" = $1`,
      gameRef,
    );
    return Object.fromEntries(rows.map((r) => [r.ref, { points: r.points, fire: r.fire }]));
  });
}

async function tournamentRow(slug: string): Promise<{ status: string; finalizedAt: Date | null; name: string }> {
  return withE2eDb(async (db) => {
    const rows = await db.$queryRawUnsafe<{ status: string; finalizedAt: Date | null; name: string }[]>(
      `SELECT status::text AS status, "finalizedAt", name FROM tournaments WHERE slug = $1`,
      slug,
    );
    return rows[0]!;
  });
}

/** On /t/<slug>: Find Match. */
async function findMatchOnArena(seat: Seat, slug: string): Promise<void> {
  await seat.page.goto(`/t/${slug}`, { waitUntil: "domcontentloaded", timeout: 120_000 });
  await expect(seat.page.getByTestId("arena-screen")).toBeVisible({ timeout: 60_000 });
  await seat.page.getByTestId("find-match").click();
  await expect(seat.page.getByTestId("arena-screen")).toHaveAttribute("data-state", /searching|matched|in_game/, { timeout: 30_000 });
}

/**
 * To the game page of `ref`. The arena's own matched → game navigation is P12-E2's (its specs cover it); here the seat
 * opens the paired game directly once INT-10 has created it.
 */
async function intoGame(seat: Seat, ref: string): Promise<void> {
  if (!new RegExp(`/game/${ref}`).test(seat.page.url())) await seat.open(ref);
  else await expect.poll(async () => (await seat.phase()) || "loading", { timeout: 90_000 }).not.toBe("loading");
}

/** Through study and into play: both press Ready when the study card shows. */
async function pastStudy(a: Seat, b: Seat): Promise<void> {
  for (const s of [a, b]) {
    const ready = s.page.getByTestId("study-ready");
    if (await ready.isVisible().catch(() => false)) await ready.click().catch(() => undefined);
  }
  for (const s of [a, b]) await s.waitPhase(/abort|your_move|their_move/, 90_000);
}

/** Two legal plies from the game's start position (chess.js; the first move in SAN order each ply). */
async function twoPlies(ref: string): Promise<string[]> {
  const fen = await withE2eDb(async (db) => {
    const rows = await db.$queryRawUnsafe<{ fen: string }[]>(`SELECT "startingFen" AS fen FROM games WHERE "referenceId" = $1`, ref);
    return rows[0]!.fen;
  });
  const chess = new Chess(fen);
  const out: string[] = [];
  for (let i = 0; i < 2; i += 1) {
    const m = chess.moves({ verbose: true }).sort((x, y) => x.san.localeCompare(y.san))[0]!;
    chess.move(m);
    out.push(`${m.from}${m.to}${m.promotion ?? ""}`);
  }
  return out;
}

async function resign(seat: Seat): Promise<void> {
  await seat.byTestId("game-menu-button").click();
  await seat.byTestId("resign-button").click();
  await seat.page.getByTestId("confirm-resign-button").click();
}

/** One viewport: the page never scrolls, the whole board (a1…h8) and both clocks are on screen. */
async function expectFits(page: Page, label: string): Promise<void> {
  const m = await page.evaluate(() => {
    const se = document.scrollingElement!;
    const rect = (sel: string) => document.querySelector(sel)?.getBoundingClientRect() ?? null;
    const a1 = rect('[data-square="a1"]');
    const h8 = rect('[data-square="h8"]');
    const clocks = [...document.querySelectorAll('[data-testid^="clock-"]')]
      .map((c) => c.getBoundingClientRect())
      .filter((r) => r.width > 0 && r.height > 0);
    const xs = a1 && h8 ? [a1.left, a1.right, h8.left, h8.right] : [];
    const ys = a1 && h8 ? [a1.top, a1.bottom, h8.top, h8.bottom] : [];
    return {
      sh: se.scrollHeight,
      ih: window.innerHeight,
      sw: se.scrollWidth,
      iw: window.innerWidth,
      board: xs.length ? { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) } : null,
      clocksOut: clocks.filter((r) => r.top < -1 || r.bottom > window.innerHeight + 1 || r.left < -1 || r.right > window.innerWidth + 1).length,
      clocks: clocks.length,
    };
  });
  expect(m.sh, `${label}: the page does not scroll`).toBeLessThanOrEqual(m.ih + 1);
  expect(m.sw, `${label}: no sideways scroll`).toBeLessThanOrEqual(m.iw + 1);
  expect(m.board, `${label}: the board renders`).not.toBeNull();
  const b = m.board!;
  expect(b.top >= -1 && b.left >= -1 && b.bottom <= m.ih + 1 && b.right <= m.iw + 1, `${label}: the board inside the viewport ${JSON.stringify(b)}`).toBe(true);
  expect(m.clocks, `${label}: both clocks render`).toBeGreaterThanOrEqual(2);
  expect(m.clocksOut, `${label}: the clocks are on screen`).toBe(0);
}

const VIEWPORTS = [
  { label: "desktop-1440", width: 1440, height: 900, phone: false },
  { label: "desktop-1440@80", width: 1800, height: 1125, phone: false },
  { label: "desktop-1440@125", width: 1152, height: 720, phone: false },
  { label: "desktop-1440@150", width: 960, height: 600, phone: false },
  { label: "ipad-landscape", width: 1180, height: 820, phone: false },
  // iPad portrait is BoardStage's stack mode but not a phone: the strip keeps its full line (plan §4.6 collapses it on
  // phones only; verify-1-cycle-2 UI 2). iPhone Safari is the short phone (393 × 659 with its toolbars).
  { label: "ipad-portrait", width: 820, height: 1180, phone: false },
  { label: "iphone", width: 393, height: 852, phone: true },
  { label: "iphone-safari", width: 393, height: 659, phone: true },
  { label: "android", width: 412, height: 915, phone: true },
] as const;

/** Fully inside the viewport (not only in the DOM, nor only inside a scrolled aside). */
async function expectInView(page: Page, testId: string, label: string): Promise<void> {
  const box = await page.getByTestId(testId).first().boundingBox();
  const vp = page.viewportSize()!;
  expect(box, `${label}: ${testId} is laid out`).not.toBeNull();
  expect(box!.y, `${label}: ${testId} top in view`).toBeGreaterThanOrEqual(0);
  expect(box!.y + box!.height, `${label}: ${testId} bottom in view`).toBeLessThanOrEqual(vp.height + 0.5);
  // Not covered by the scrolled aside's clip: the element at the centre of each of its line boxes is the element
  // itself (or inside it). Per line box, not the bounding box: the tournament line is inline and wraps on a narrow
  // aside, and the bounding box's centre then falls between its two lines, on the parent (REGRESSION-3, desktop-1440).
  const hit = await page.getByTestId(testId).first().evaluate((el) => {
    const rects = [...el.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
    return (
      rects.length > 0 &&
      rects.every((r) => {
        const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !!at && (el === at || el.contains(at));
      })
    );
  });
  expect(hit, `${label}: ${testId} is not clipped or covered`).toBe(true);
}

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.E2E_REVIEW_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, `game-strip-${name}.png`) });
}

/** axe on one part of the game screen, light and dark: no serious or critical violation. */
async function expectAxeClean(page: Page, selector: string, label: string): Promise<void> {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const axe = await new AxeBuilder({ page }).include(selector).analyze();
    const serious = axe.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
    expect(serious.map((v) => `${v.id}: ${v.help}`), `${label} (${colorScheme})`).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: null });
}

async function setEndsIn(request: APIRequestContext, slug: string, endsInSec: number): Promise<void> {
  const res = await request.post(`/api/test/tournaments/${slug}/time`, { data: { endsInSec }, headers: { "x-e2e-token": TOKEN() } });
  expect(res.status(), `TH-1 ${slug}`).toBeLessThan(300);
}

test.describe("tournament game strip and result", { tag: ["@p12", "@state:V4TournamentGame.tournament", "@state:V4TournamentGameOver.over_tournament"] }, () => {
  test("strip, fit, result line = game_players, CTAs, Find Match from the card, arena closed, See Results", async ({ page, leasePersona, seat, telemetry, request }) => {
    test.setTimeout(480_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInAdmin(page, leasePersona, "/admin");
    const name = `E2E Strip ${Date.now().toString(36)}`;
    telemetry.forbid(name);
    const create = await page.request.post("/api/admin/tournaments", {
      data: {
        name,
        description: "",
        clock: "5+3",
        durationMinutes: 30,
        startsAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        maxParticipants: 8,
        positionRefs: [await publishedRef()],
        visibility: "public",
      },
      headers: { "Idempotency-Key": randomUUID() },
    });
    expect(create.status(), await create.text()).toBe(201);
    const slug = ((await create.json()) as { data: { slug: string } }).data.slug;
    made.push(slug);

    const k = await seat("K");
    const l = await seat("L");
    for (const s of [k, l]) expect((await s.page.request.post(`/api/tournaments/${slug}/participants`, { data: {} })).status()).toBe(201);
    const start = await page.request.post(`/api/tournaments/${slug}/start`, { data: {} });
    expect(start.status(), await start.text()).toBe(200);

    // ── Game 1: paired from the arena ───────────────────────────────────────────────────────────────────────────
    await findMatchOnArena(k, slug);
    await findMatchOnArena(l, slug);
    const g1 = await liveGameRef(slug);
    await intoGame(k, g1);
    await intoGame(l, g1);
    await pastStudy(k, l);
    const s = await byColor(k, l);
    await playLine(s, await twoPlies(g1));
    for (const x of [s.w, s.b]) await x.waitPhase(/your_move|their_move/);

    // The strip (§4.6) on both players' screens.
    for (const x of [s.w, s.b]) {
      const strip = x.page.getByTestId("tournament-strip");
      await expect(strip).toBeVisible();
      await expect(x.page.getByTestId("tournament-strip-name")).toHaveText(name);
      await expect(x.page.getByTestId("tournament-strip-line")).toContainText(/^\d+:\d{2} LEFT · YOU’RE (1ST|2ND) · 0 PTS/);
      await expect(x.page.getByTestId("tournament-strip-standings")).toHaveAttribute("href", `/t/${slug}`);
      await expect(x.page.getByTestId("game-header-right")).toHaveText("Arena · 5+3");
      const box = await x.page.getByTestId("tournament-strip-standings").boundingBox();
      expect(box!.height, "Standings target ≥ 44 px").toBeGreaterThanOrEqual(44);
    }

    await expectAxeClean(s.w.page, '[data-testid="tournament-strip"]', "the strip");

    // One viewport with the strip, every device size (the white seat's page).
    const positionLabel = (await s.w.page.getByTestId("game-header-left").innerText()).trim();
    expect(positionLabel, "the panel header names the arena position (§4.6)").not.toBe("");
    for (const v of VIEWPORTS) {
      await s.w.page.setViewportSize({ width: v.width, height: v.height });
      await expect(s.w.page.getByTestId("tournament-strip")).toBeVisible();
      // Phones and iPad portrait have no panel header: the top bar names the position (verify-1-cycle-2 UI 2).
      if (/ipad-portrait|iphone|android/.test(v.label)) {
        await expect(s.w.page.getByTestId("game-topbar-position"), `${v.label}: the position in the top bar`).toHaveText(positionLabel, { ignoreCase: true });
      }
      await expectFits(s.w.page, v.label);
      const line = (await s.w.page.getByTestId("tournament-strip-line").innerText()).trim();
      if (v.phone) expect(line, `${v.label}: the phone line`).toMatch(/^\d+:\d{2} · (1ST|2ND) · 0 PTS$/);
      else expect(line, `${v.label}: the full line`).toMatch(/^\d+:\d{2} LEFT · YOU’RE (1ST|2ND) · 0 PTS$/);
      await shot(s.w.page, `tournament-${v.label}`);
    }
    await s.w.page.setViewportSize({ width: 1440, height: 900 });

    // ── Game 1 ends: White resigns ─────────────────────────────────────────────────────────────────────────────────
    await resign(s.w);
    await s.w.waitPhase("over_resign_loss");
    await s.b.waitPhase("over_resign_win");
    const rows = await gamePoints(g1);
    expect(rows[s.b.ref]).toEqual({ points: 2, fire: false });
    expect(rows[s.w.ref]).toEqual({ points: 0, fire: false });
    const winLine = s.b.page.getByTestId("game-result-tournament");
    const lossLine = s.w.page.getByTestId("game-result-tournament");
    await expect(winLine).toHaveText(/^\+2 points · 1st of 2 · \d+:\d{2} left in the arena$/, { timeout: 30_000 });
    await expect(lossLine).toHaveText(/^0 points · 2nd of 2 · \d+:\d{2} left in the arena$/, { timeout: 30_000 });
    await expect(winLine).toHaveAttribute("data-points", String(rows[s.b.ref]!.points));
    await expect(lossLine).toHaveAttribute("data-points", String(rows[s.w.ref]!.points));
    for (const x of [s.w, s.b]) {
      await expect(x.page.getByTestId("arena-find-match")).toBeVisible();
      await expect(x.page.getByTestId("arena-back")).toHaveAttribute("href", `/t/${slug}`);
      await expect(x.page.getByTestId("rematch-button")).toHaveCount(0);
      await expect(x.page.getByTestId("new-game")).toHaveCount(0);
      // Board `over_tournament`: the header's right side names the arena once the game has ended.
      await expect(x.page.getByTestId("game-header-right")).toHaveText(name);
    }
    await expectAxeClean(s.b.page, '[data-testid="game-result"]', "the tournament result card");
    for (const v of VIEWPORTS) {
      await s.b.page.setViewportSize({ width: v.width, height: v.height });
      await expectFits(s.b.page, `over ${v.label}`);
      // Find Match is always reachable (§4.4): the points line and both arena CTAs are in view on every device,
      // iPhone Safari included (verify-1-cycle-2 UI 1: they sat 640 px down an 86 px aside).
      for (const id of ["game-result-tournament", "arena-find-match", "arena-back"]) await expectInView(s.b.page, id, `over ${v.label}`);
      await shot(s.b.page, `over_tournament-${v.label}`);
    }
    await s.b.page.setViewportSize({ width: 1440, height: 900 });
    await telemetry.expect("tournament_game_finished", { points_awarded: 2, fire: false, rank: 1, of: 2 }, { source: "client" });

    // A reload keeps the line: the RSC snapshot carries this game's game_players values.
    await s.b.open(g1);
    await expect(s.b.page.getByTestId("game-result-tournament")).toHaveText(/^\+2 points · 1st of 2 · /, { timeout: 30_000 });

    // ── Find Match from the card → /t/<slug> searching; the other player pairs them ────────────────────────────────
    const winner = s.b;
    const loser = s.w;
    await winner.page.getByTestId("arena-find-match").click();
    await expect(winner.page).toHaveURL(new RegExp(`/t/${slug}(\\?view=\\w+)?$`), { timeout: 30_000 });
    await expect(winner.page.getByTestId("arena-screen")).toHaveAttribute("data-state", "searching", { timeout: 30_000 });
    await expect(winner.page.getByTestId("pairing-searching")).toBeVisible();
    await telemetry.expect("game_over_cta", { cta: "find_match" }, { source: "client" });
    await telemetry.expect("arena_find_match_clicked", { from_game_over: true }, { source: "client" });
    await loser.page.getByTestId("arena-find-match").click();
    await expect(loser.page).toHaveURL(new RegExp(`/t/${slug}(\\?view=\\w+)?$`), { timeout: 30_000 });
    const g2 = await liveGameRef(slug, [g1]);
    await intoGame(winner, g2);
    await intoGame(loser, g2);
    await pastStudy(winner, loser);
    const s2 = await byColor(winner, loser);
    await playLine(s2, await twoPlies(g2));
    await expect(s2.w.page.getByTestId("tournament-strip-line")).toContainText(/LEFT · YOU’RE (1ST|2ND) · \d+ PTS/, { timeout: 30_000 });

    // ── The arena closes while game 2 runs: "ARENA CLOSED · THIS GAME STILL COUNTS" ───────────────────────────────
    await setEndsIn(request, slug, 2);
    await expect.poll(async () => new Date((await withE2eDb((db) => db.$queryRawUnsafe<{ e: Date }[]>(`SELECT "endsAt" AS e FROM tournaments WHERE slug = $1`, slug)))[0]!.e).getTime() <= Date.now(), { timeout: 15_000 }).toBe(true);
    for (const x of [s2.w, s2.b]) {
      await expect(x.page.getByTestId("tournament-strip-line")).toContainText("ARENA CLOSED · THIS GAME STILL COUNTS", { timeout: 30_000 });
    }
    await shot(s2.w.page, "tournament-arena-closed");

    // Game 2 ends → no Find Match; once the arena is finalized, See Results.
    await resign(s2.w);
    await s2.b.waitPhase("over_resign_win");
    for (const x of [s2.w, s2.b]) {
      await expect(x.page.getByTestId("game-result-tournament")).toContainText("the arena has closed", { timeout: 30_000 });
      await expect(x.page.getByTestId("arena-find-match")).toHaveCount(0);
    }
    await expect.poll(async () => (await tournamentRow(slug)).finalizedAt !== null, { timeout: 60_000, message: "the socket finalizes the arena after its last game" }).toBe(true);
    for (const x of [s2.w, s2.b]) {
      await expect(x.page.getByTestId("arena-see-results")).toHaveAttribute("href", `/t/${slug}/results`, { timeout: 30_000 });
    }
    await shot(s2.b.page, "over_tournament-see-results");
    const r2 = await gamePoints(g2);
    expect(r2[s2.b.ref]!.points, "a game finished after endsAt still counts").toBe(2);
  });
});
