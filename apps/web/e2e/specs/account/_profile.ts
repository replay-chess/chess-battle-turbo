// Shared helpers of the Profile specs (phase-10 plan §12.5 profile rows, §13 WP1). The `account-v3` flag is on in every
// P10 e2e env (playwright.config.ts `withP4Flags`); the players are pool users leased to the `p10-profile` and
// `p10-rival` personas (fixtures/lease.ts → packages/db/seed/p10-personas.ts), whose games are real CC0 Lichess games,
// a Chess.com fixture import and two legend practice games, two of them graded by the running worker.
import type { APIRequestContext, Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { p10Username } from "@repo/db/seed/p10-persona-states";
import { withE2eDb } from "../../fixtures/db";

export const P10 = "@p10";

/** The handle the persona writer gives a pool user (`p10a_03`, `p10r_04`). */
export function personaHandle(prefix: "p10a" | "p10r", pool: number): string {
  return p10Username(prefix, pool);
}

/** Opens `/@{u}` and waits for the profile root (the RSC renders it; hydration follows). */
export async function openProfile(page: Page, username: string, query = ""): Promise<void> {
  await page.goto(`/@${username}${query}`, { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("profile")).toBeVisible({ timeout: 60_000 });
}

/** Rows read straight from Postgres (the e2e database is rc-p10-dev-pg; fixtures/db.ts refuses anything else). */
export function gameRowsByRef(refs: readonly string[]): Promise<{ ref: string; status: string; fen: string | null; pgn: string | null }[]> {
  return withE2eDb(async (db) =>
    db.$queryRawUnsafe<{ ref: string; status: string; fen: string | null; pgn: string | null }[]>(
      `SELECT "referenceId" AS ref, "analysisStatus"::text AS status, fen, pgn FROM games WHERE "referenceId" = ANY($1::text[])`,
      [...refs],
    ),
  );
}

/** The review jobs of these games (P3's enqueue: one ANALYZE_GAME row per game, priority REVIEW_BATCH). */
export function reviewJobsOf(refs: readonly string[]): Promise<{ ref: string; kind: string; status: string; priority: number }[]> {
  return withE2eDb(async (db) =>
    db.$queryRawUnsafe<{ ref: string; kind: string; status: string; priority: number }[]>(
      `SELECT g."referenceId" AS ref, j.kind::text AS kind, j.status::text AS status, j.priority::int AS priority
         FROM jobs j JOIN games g ON g.id = j."gameId"
        WHERE g."referenceId" = ANY($1::text[]) AND j.kind = 'ANALYZE_GAME'`,
      [...refs],
    ),
  );
}

/** The users row of a leased persona (ref, handle, visibility). */
export function userRowByEmail(email: string): Promise<{ id: string; ref: string; username: string | null; visibility: string } | null> {
  return withE2eDb(async (db) => {
    const rows = await db.$queryRawUnsafe<{ id: string; ref: string; username: string | null; visibility: string }[]>(
      `SELECT id::text AS id, "referenceId" AS ref, username, visibility::text AS visibility FROM users WHERE lower(email) = lower($1) LIMIT 1`,
      email,
    );
    return rows[0] ?? null;
  });
}

/** `{ data, meta }` of a JSON API call made with the page's cookies. */
export async function apiJson<T = unknown, M = Record<string, unknown>>(
  request: APIRequestContext,
  path: string,
): Promise<{ status: number; data: T; meta: M; headers: Record<string, string> }> {
  const res = await request.get(path);
  const body = (await res.json().catch(() => ({}))) as { data?: T; meta?: M };
  return { status: res.status(), data: body.data as T, meta: (body.meta ?? {}) as M, headers: res.headers() };
}

/** True when the document itself does not scroll (plan §4.0 one-viewport rule; panels scroll inside). */
export function documentFits(page: Page): Promise<boolean> {
  return page.evaluate(() => document.scrollingElement!.scrollHeight <= window.innerHeight + 1);
}
