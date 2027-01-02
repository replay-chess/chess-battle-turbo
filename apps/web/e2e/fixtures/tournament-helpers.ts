// Shared helpers of the Phase 12 tournament specs (phase-12 plan §12.3 "E2E creates its own data through the admin API
// as E2E_ADMIN_EMAIL, shifts time with TH-1 … and cleans up through TH-2"). Rewritten for the v3 arena (WP-H): the
// legacy helpers (POST /api/tournament/create, temporary Clerk users) went with the legacy `tournament.spec.ts`.
//
// Every arena a spec makes goes through the product: ADM-8b (`POST /api/admin/tournaments`) as the leased `p12-admin`
// (a pool user whose LOCAL users.role is ADMIN; the plan's E2E_ADMIN_EMAIL until the owner provisions one), joins
// through TOU-4a, the start through TOU-9a, pairing through the socket (`TOURNAMENT_ENGINE=on`) and INT-10, scoring
// through P2's finish. `ArenaJanitor` removes them with their games through TH-2. Reads go to the e2e database (a
// loopback Postgres only: fixtures/db.ts refuses any other host).
import { randomUUID } from "node:crypto";
import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { Chess } from "chess.js";
import { withE2eDb } from "./db";
import type { Seat } from "./games";

export const P12_TAG = "@p12";
export const testToken = (): string => process.env.E2E_TEST_TOKEN ?? "";
const hookHeaders = () => ({ "x-e2e-token": testToken() });

export type ArenaVisibility = "public" | "invite";
export type ArenaInput = {
  name: string;
  /** Minutes from now (ADM-8b refuses a start under 10 minutes away). */
  startsInMin?: number;
  durationMinutes?: number;
  maxParticipants?: number;
  visibility?: ArenaVisibility;
  clock?: string;
  positionRefs?: string[];
};
export type Arena = { slug: string; name: string; inviteCode: string | null; id: string };

/** PUBLISHED positions with a title (P8's catalogue), oldest first. */
export async function publishedPositions(limit = 20): Promise<{ ref: string; fen: string; title: string }[]> {
  const rows = await withE2eDb((db) =>
    db.$queryRawUnsafe<{ ref: string; fen: string; title: string }[]>(
      `SELECT "referenceId" AS ref, fen, title FROM chess_positions WHERE status = 'PUBLISHED' AND "isActive" AND title IS NOT NULL ORDER BY id LIMIT $1`,
      limit,
    ),
  );
  expect(rows.length, "PUBLISHED positions (P8 catalogue)").toBeGreaterThan(0);
  return rows;
}

/** ADM-8b as the signed-in admin (a page or its request context). */
export async function createArena(admin: Page | APIRequestContext, input: ArenaInput): Promise<Arena> {
  const request = "request" in admin ? admin.request : admin;
  const positionRefs = input.positionRefs ?? [(await publishedPositions(1))[0]!.ref];
  const res = await request.post("/api/admin/tournaments", {
    data: {
      name: input.name,
      description: "",
      clock: input.clock ?? "5+3",
      durationMinutes: input.durationMinutes ?? 30,
      startsAt: new Date(Date.now() + (input.startsInMin ?? 20) * 60_000).toISOString(),
      maxParticipants: input.maxParticipants ?? 8,
      positionRefs,
      visibility: input.visibility ?? "public",
    },
    headers: { "Idempotency-Key": randomUUID() },
  });
  expect(res.status(), `ADM-8b: ${await res.text()}`).toBe(201);
  const slug = ((await res.json()) as { data: { slug: string } }).data.slug;
  const row = (await tournamentRow(slug))!;
  return { slug, name: input.name, inviteCode: row.inviteCode, id: row.id };
}

/** TH-2 for every arena a test made (call `clean` from afterEach), newest first. */
export class ArenaJanitor {
  private readonly slugs: string[] = [];
  add(slug: string): string {
    this.slugs.push(slug);
    return slug;
  }
  async clean(request: APIRequestContext): Promise<void> {
    while (this.slugs.length) {
      const slug = this.slugs.pop()!;
      const res = await request.delete(`/api/test/tournaments/${encodeURIComponent(slug)}`, { headers: hookHeaders() });
      expect(res.status(), `TH-2 removes ${slug}`).toBeLessThan(300);
    }
  }
}

/** TOU-4a for the page's viewer; returns the status. */
export async function joinArena(page: Page, slug: string, inviteCode?: string | null): Promise<number> {
  const res = await page.request.post(`/api/tournaments/${slug}/participants`, { data: inviteCode ? { inviteCode } : {} });
  return res.status();
}

/** TOU-9a (host or admin). */
export async function startArena(page: Page, slug: string): Promise<void> {
  const res = await page.request.post(`/api/tournaments/${slug}/start`, { data: {} });
  expect(res.status(), `TOU-9a: ${await res.text()}`).toBe(200);
}

/** TH-1: `{ startsInSec }` while LOBBY, `{ endsInSec, lateJoinInSec }` while ACTIVE. */
export async function shiftArena(request: APIRequestContext, slug: string, body: { startsInSec?: number; endsInSec?: number; lateJoinInSec?: number }): Promise<void> {
  const res = await request.post(`/api/test/tournaments/${slug}/time`, { data: body, headers: hookHeaders() });
  expect(res.status(), `TH-1 ${slug}: ${await res.text()}`).toBeLessThan(300);
}

export type TournamentRow = {
  id: string;
  slug: string;
  name: string;
  status: string;
  inviteCode: string | null;
  participantCount: number;
  endsAt: Date | null;
  finalizedAt: Date | null;
};
export async function tournamentRow(slug: string): Promise<TournamentRow | null> {
  const rows = await withE2eDb((db) =>
    db.$queryRawUnsafe<TournamentRow[]>(
      `SELECT id::text AS id, slug, name, status::text AS status, "inviteCode", "participantCount"::int AS "participantCount", "endsAt", "finalizedAt"
         FROM tournaments WHERE slug = $1`,
      slug,
    ),
  );
  return rows[0] ?? null;
}

export type ParticipantRow = { email: string; score: number; streak: number; fire: boolean; games: number; joinOrder: number | null; finalRank: number | null };
/** The standings rows of one arena (join order), by lower-cased user email. */
export async function participantRows(slug: string): Promise<ParticipantRow[]> {
  return withE2eDb((db) =>
    db.$queryRawUnsafe<ParticipantRow[]>(
      `SELECT lower(u.email) AS email, p.score::int AS score, p.streak::int AS streak, p.fire, p."gamesPlayed"::int AS games,
              p."joinOrder"::int AS "joinOrder", p."finalRank"::int AS "finalRank"
         FROM tournament_participants p JOIN tournaments t ON t.id = p."tournamentId" JOIN users u ON u.id = p."userId"
        WHERE t.slug = $1 ORDER BY p."joinOrder"`,
      slug,
    ),
  );
}

/** The newest IN_PROGRESS game of the arena INT-10 created (not one of `exclude`). */
export async function liveGameRef(slug: string, exclude: readonly string[] = [], timeout = 60_000): Promise<string> {
  let ref: string | null = null;
  await expect
    .poll(
      async () => {
        const rows = await withE2eDb((db) =>
          db.$queryRawUnsafe<{ ref: string }[]>(
            `SELECT g."referenceId" AS ref FROM games g JOIN tournaments t ON t.id = g."tournamentId"
              WHERE t.slug = $1 AND g.status = 'IN_PROGRESS' AND NOT (g."referenceId" = ANY($2::text[])) ORDER BY g.id DESC LIMIT 1`,
            slug,
            [...exclude],
          ),
        );
        ref = rows[0]?.ref ?? null;
        return ref;
      },
      { timeout, message: "INT-10 created the pairing's game" },
    )
    .not.toBeNull();
  return ref!;
}

/** The game's per-player tournament points and fire flag by lower-cased user email (P2's finish clause). */
export async function gamePoints(gameRef: string): Promise<Record<string, { points: number | null; fire: boolean }>> {
  const rows = await withE2eDb((db) =>
    db.$queryRawUnsafe<{ email: string; points: number | null; fire: boolean }[]>(
      `SELECT lower(u.email) AS email, gp."tournamentPoints"::int AS points, gp."tournamentFire" AS fire
         FROM game_players gp JOIN games g ON g.id = gp."gameId" JOIN users u ON u.id = gp."userId" WHERE g."referenceId" = $1`,
      gameRef,
    ),
  );
  return Object.fromEntries(rows.map((r) => [r.email, { points: r.points, fire: r.fire }]));
}

export async function startingFen(gameRef: string): Promise<string> {
  const rows = await withE2eDb((db) => db.$queryRawUnsafe<{ fen: string }[]>(`SELECT "startingFen" AS fen FROM games WHERE "referenceId" = $1`, gameRef));
  return rows[0]!.fen;
}

/**
 * `n` legal plies from the game's start that never end it: the first move in SAN order each ply that does not mate,
 * stalemate, leave insufficient material or bring back a position already seen (so no repetition either).
 */
export async function quietPlies(gameRef: string, n: number): Promise<string[]> {
  return quietLine(await startingFen(gameRef), n);
}
export function quietLine(fen: string, n: number): string[] {
  const chess = new Chess(fen);
  const key = (c: Chess) => c.fen().split(" ").slice(0, 4).join(" ");
  const seen = new Set([key(chess)]);
  const out: string[] = [];
  for (let i = 0; i < n; i += 1) {
    const m = chess
      .moves({ verbose: true })
      .sort((x, y) => x.san.localeCompare(y.san))
      .find((x) => {
        const c = new Chess(chess.fen());
        c.move(x);
        return !c.isGameOver() && !seen.has(key(c));
      });
    if (!m) throw new Error(`no quiet move at ply ${i + 1} from ${fen}`);
    chess.move(m);
    seen.add(key(chess));
    out.push(`${m.from}${m.to}${m.promotion ?? ""}`);
  }
  return out;
}

/**
 * Eight plies that bring the start position back twice (threefold): a reversible piece move for each side, out and back
 * twice, with no check on the way. Null when the position has no such pair.
 */
export function repetitionLine(fen: string): string[] | null {
  const quiet = (c: Chess) =>
    c
      .moves({ verbose: true })
      .filter((m) => !m.captured && !m.promotion && "nbq".includes(m.piece) && !/[+#]/.test(m.san))
      .sort((x, y) => x.san.localeCompare(y.san));
  for (const a of quiet(new Chess(fen))) {
    const afterA = new Chess(fen);
    afterA.move(a);
    for (const b of quiet(afterA)) {
      const c = new Chess(fen);
      const steps = [a, b, { from: a.to, to: a.from }, { from: b.to, to: b.from }];
      const uci: string[] = [];
      let ok = true;
      for (let k = 0; k < 8 && ok; k += 1) {
        const step = steps[k % 4]!;
        try {
          const m = c.move({ from: step.from, to: step.to });
          if (/[+#]/.test(m.san)) ok = false;
          uci.push(`${m.from}${m.to}`);
        } catch {
          ok = false;
        }
      }
      if (ok && c.isThreefoldRepetition()) return uci;
    }
  }
  return null;
}

/** Through study and into play: both press Ready when the study card shows. */
export async function pastStudy(a: Seat, b: Seat): Promise<void> {
  for (const s of [a, b]) {
    const ready = s.page.getByTestId("study-ready");
    if (await ready.isVisible().catch(() => false)) await ready.click().catch(() => undefined);
  }
  for (const s of [a, b]) await s.waitPhase(/abort|your_move|their_move/, 90_000);
}

export async function resign(seat: Seat): Promise<void> {
  await seat.byTestId("game-menu-button").click();
  await seat.byTestId("resign-button").click();
  await seat.page.getByTestId("confirm-resign-button").click();
}

export async function offerDraw(seat: Seat): Promise<void> {
  const button = seat.byTestId("offer-draw-button");
  if (await button.isVisible().catch(() => false)) return button.click();
  await seat.byTestId("game-menu-button").click();
  await seat.page.getByTestId("offer-draw-menu-item").click();
}

/** The server's refusal of this seat's `tournament:find_match` in the frames received since `mark`, or null. */
function findMatchRefusal(seat: Seat, mark: number): { code: string; gameRef?: string } | null {
  const sent = seat.link.sent();
  for (let i = sent.length - 1; i >= 0; i--) {
    const id = /^42(\d+)\["tournament:find_match"/.exec(sent[i]!)?.[1];
    if (!id) continue;
    const ack = seat.link.framesSince(mark).find((f) => f.startsWith(`43${id}[`));
    const answer = ack ? (JSON.parse(ack.slice(2 + id.length)) as [{ ok: boolean; code?: string; gameRef?: string }])[0] : null;
    return answer && !answer.ok ? { code: answer.code ?? "no code", gameRef: answer.gameRef } : null;
  }
  return null;
}

/** "FRIEND WAITING_FOR_OPPONENT, <white> v <black>, created <time>": which game made a player busy. */
async function describeGame(ref: string): Promise<string> {
  const rows = await withE2eDb((db) =>
    db.$queryRawUnsafe<{ line: string }[]>(
      `SELECT concat_ws(' ', g.mode, g.status || ',', coalesce(w.email, 'nobody'), 'v', coalesce(b.email, 'nobody') || ', created', g."createdAt") AS line
         FROM games g LEFT JOIN users w ON w.id = g."whitePlayerId" LEFT JOIN users b ON b.id = g."blackPlayerId" WHERE g."referenceId" = $1`,
      ref,
    ),
  ).catch(() => []);
  return rows[0]?.line ?? "not in the database";
}

/**
 * On /t/<slug> (opened unless `navigate: false`): Find Match, and wait for the arena to leave idle. A refused search
 * fails at once with the server's code and, for `already_in_game`, the game. The refusal is read from the socket's
 * answer: on `already_in_game` the page leaves for that game, and the arena with its `data-find-refusal` is gone
 * (CI run 53246538382: the read of that attribute had no timeout and held the test for its whole 19 minutes).
 */
export async function findMatch(seat: Seat, slug: string, opts: { navigate?: boolean } = {}): Promise<void> {
  if (opts.navigate !== false) {
    await seat.page.goto(`/t/${slug}`, { waitUntil: "domcontentloaded", timeout: 120_000 });
    await expect(seat.page.getByTestId("arena-screen")).toBeVisible({ timeout: 60_000 });
  }
  const mark = seat.link.mark();
  await seat.page.getByTestId("find-match").click();
  const screen = seat.page.getByTestId("arena-screen");
  const attribute = (name: string) => screen.getAttribute(name, { timeout: 1_000 }).catch(() => null);
  let refused: ReturnType<typeof findMatchRefusal> = null;
  try {
    await expect
      .poll(
        async () => {
          refused = findMatchRefusal(seat, mark);
          return refused ? "refused" : await attribute("data-state");
        },
        { timeout: 30_000 },
      )
      .toMatch(/searching|matched|in_game|refused/);
  } catch (err) {
    // No answer from the server: a refusal the page made itself (`not_connected`) is on the screen.
    const code = await attribute("data-find-refusal");
    throw new Error(`${seat.letter}: Find Match on ${slug} did not leave idle${code ? `: refused with ${code}` : " (no refusal)"}`, { cause: err });
  }
  const r = refused as ReturnType<typeof findMatchRefusal>;
  if (r) {
    const game = r.gameRef ? ` (${r.gameRef}: ${await describeGame(r.gameRef)})` : "";
    throw new Error(`${seat.letter}: Find Match on ${slug} was refused with ${r.code}${game}`);
  }
}

/** Both seats are on the paired game through the arena's own matched → game navigation, out of `loading`. */
export async function intoGame(seats: readonly Seat[], ref: string): Promise<void> {
  for (const s of seats) {
    await expect(s.page).toHaveURL(new RegExp(`/game/${ref}`), { timeout: 60_000 });
    await expect.poll(async () => (await s.phase()) || "loading", { timeout: 90_000 }).not.toBe("loading");
  }
}

/** The users row's public display name (what standings and the lobby show). */
export async function displayNameOf(email: string): Promise<string> {
  const rows = await withE2eDb((db) =>
    db.$queryRawUnsafe<{ n: string }[]>(
      `SELECT COALESCE(NULLIF(trim("displayName"), ''), NULLIF(trim(name), ''), username, 'Player') AS n FROM users WHERE lower(email) = lower($1)`,
      email,
    ),
  );
  return rows[0]!.n;
}

/** The seat's socket acknowledged a `tournament:watch` (the room's live events reach it from now on). */
export async function watchAcked(seat: Seat, timeout = 30_000): Promise<void> {
  await expect
    .poll(() => seat.link.frames().some((f) => /^43\d*\[\{"ok":true,"standingsVersion"/.test(f)), { timeout, message: `${seat.letter}: tournament:watch acknowledged` })
    .toBe(true);
}

/** Sets a marker on `window`; `expectNoReload` fails when a navigation replaced the document since. */
export async function markNoReload(page: Page): Promise<void> {
  await page.evaluate(() => ((window as unknown as { __p12NoReload?: number }).__p12NoReload = 1));
}
export async function expectNoReload(page: Page, label: string): Promise<void> {
  expect(await page.evaluate(() => (window as unknown as { __p12NoReload?: number }).__p12NoReload ?? null), `${label}: no reload`).toBe(1);
}

/** The request paths of `pages` matching `pattern` while `fn` runs (the "zero tournament requests" checks). */
export async function requestsDuring(pages: readonly Page[], pattern: RegExp, fn: () => Promise<void>): Promise<string[]> {
  const seen: string[] = [];
  const on = (r: { url(): string }) => {
    const u = new URL(r.url());
    if (pattern.test(u.pathname)) seen.push(u.pathname);
  };
  for (const p of pages) p.on("request", on);
  try {
    await fn();
  } finally {
    for (const p of pages) p.off("request", on);
  }
  return seen;
}

/** The relative path of an absolute invite URL (links are built from NEXT_PUBLIC_SITE_URL). */
export const pathOf = (url: string): string => {
  const u = new URL(url);
  return `${u.pathname}${u.search}`;
};
