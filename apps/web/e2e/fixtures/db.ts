// The e2e database fixture (phase-09 plan §12.0 X5, §12.4 challenge-expiry and ratings): the few states a spec cannot
// reach through the UI in a test's time — a challenge's `expiresAt` moved into the past (expiry is compared with the
// database clock, so `x-rc-now` cannot move it) — and read-only checks of what the product wrote.
//
// LOOPBACK HOSTS ONLY: it refuses any DATABASE_URL / DIRECT_URL whose host is not localhost, 127.0.0.1, ::1 or the CI
// service container `postgres`. Specs that need it run against the CI-like local stack (build/phase9/bin/e2e.sh, CI's
// Docker Postgres), never against the deployed dev site or Neon; there they skip with that reason.
import type { PrismaClient } from "@repo/db";

export const DB_FIXTURE_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "postgres"]);

/** The run's database URL when its host is a loopback (or CI) host, else null. */
export function e2eDbUrl(env: Readonly<Record<string, string | undefined>> = process.env): string | null {
  const url = env.DIRECT_URL || env.DATABASE_URL;
  if (!url) return null;
  try {
    return DB_FIXTURE_HOSTS.has(new URL(url).hostname) ? url : null;
  } catch {
    return null;
  }
}

/** Why the fixture is unavailable (for test.skip), or null when it can run. */
export function dbFixtureUnavailable(env: Readonly<Record<string, string | undefined>> = process.env): string | null {
  if (!(env.DIRECT_URL || env.DATABASE_URL)) return "no DATABASE_URL: the e2e database fixture needs the local stack";
  return e2eDbUrl(env) ? null : "DATABASE_URL is not a loopback host: the e2e database fixture never touches a remote database";
}

/** Runs `fn` with a client on the run's loopback database; throws for any other host. */
export async function withE2eDb<T>(fn: (db: PrismaClient) => Promise<T>, env: Readonly<Record<string, string | undefined>> = process.env): Promise<T> {
  const url = e2eDbUrl(env);
  if (!url) throw new Error(dbFixtureUnavailable(env) ?? "e2e db fixture unavailable");
  const { PrismaClient } = await import("@repo/db");
  const db = new PrismaClient({ datasourceUrl: url });
  try {
    return await fn(db);
  } finally {
    await db.$disconnect();
  }
}

/**
 * Holds one named lock per name across every Playwright worker of the run, waiting for the ones another test holds.
 * Postgres session advisory locks, taken in name order so two tests that want several names cannot block each other;
 * a worker that dies frees its locks with its connection. Returns the release.
 */
export async function holdRunLocks(names: readonly string[]): Promise<() => Promise<void>> {
  const url = e2eDbUrl();
  if (!url) throw new Error(dbFixtureUnavailable() ?? "e2e db fixture unavailable");
  const single = new URL(url);
  single.searchParams.set("connection_limit", "1");
  const { PrismaClient } = await import("@repo/db");
  const db = new PrismaClient({ datasourceUrl: single.toString() });
  try {
    for (const name of [...new Set(names)].sort()) {
      await db.$executeRawUnsafe(`SELECT pg_advisory_lock(hashtext('rc-e2e-hold'), hashtext($1))`, name);
    }
  } catch (err) {
    await db.$disconnect();
    throw err;
  }
  return () => db.$disconnect();
}

/** Moves a challenge's expiry `minutes` into the past (before its first view). Returns the rows changed (0 or 1). */
export function expireChallenge(code: string, minutes = 1): Promise<number> {
  return withE2eDb((db) =>
    db.$executeRawUnsafe(
      `UPDATE challenges SET "expiresAt" = (now() AT TIME ZONE 'UTC') - ($2::int * interval '1 minute') WHERE code = $1`,
      code,
      minutes,
    ),
  );
}

export type ChallengeRowView = { status: string; rated: boolean; gameRef: string | null; whiteEmail: string | null; blackEmail: string | null };

/** The stored challenge and its game's players (read only). */
export function challengeRow(code: string): Promise<ChallengeRowView | null> {
  return withE2eDb(async (db) => {
    const rows = await db.$queryRawUnsafe<ChallengeRowView[]>(
      `SELECT c.status::text AS status, c.rated, g."referenceId" AS "gameRef", w.email AS "whiteEmail", b.email AS "blackEmail"
         FROM challenges c
         LEFT JOIN games g ON g.id = c."gameId"
         LEFT JOIN users w ON w.id = g."whitePlayerId"
         LEFT JOIN users b ON b.id = g."blackPlayerId"
        WHERE c.code = $1`,
      code,
    );
    return rows[0] ?? null;
  });
}

/** The user's open challenge codes, newest first (read only). */
export function openChallengeCodes(email: string): Promise<string[]> {
  return withE2eDb(async (db) => {
    const rows = await db.$queryRawUnsafe<{ code: string }[]>(
      `SELECT c.code FROM challenges c JOIN users u ON u.id = c."creatorId"
        WHERE lower(u.email) = lower($1) AND c.status = 'OPEN' AND c."expiresAt" > (now() AT TIME ZONE 'UTC')
        ORDER BY c."createdAt" DESC, c.id DESC`,
      email,
    );
    return rows.map((r) => r.code);
  });
}

/**
 * Ends the live human games (ONLINE / FRIEND, IN_PROGRESS) left behind by an interrupted earlier run for these users,
 * through P2's own abort writer with `abortedBy: "stale"` (what the server's stale sweep does), so a spec starts from
 * "no live game" — accepting a challenge refuses a second game (409 already_in_game). Returns the games ended.
 */
export function endStaleLiveGames(emails: readonly string[]): Promise<number> {
  return withE2eDb(async (db) => {
    const rows = await db.$queryRawUnsafe<{ id: bigint }[]>(
      `SELECT g.id FROM games g
        WHERE g.status = 'IN_PROGRESS' AND g.mode IN ('ONLINE', 'FRIEND')
          AND (g."whitePlayerId" IN (SELECT id FROM users WHERE lower(email) = ANY($1::text[]))
            OR g."blackPlayerId" IN (SELECT id FROM users WHERE lower(email) = ANY($1::text[])))`,
      emails.map((e) => e.toLowerCase()),
    );
    // fix-r9 (one-live-game.spec red on c2ef30cd and after, alone and at low load: member N kept two FRIEND games
    // WAITING_FOR_OPPONENT from earlier runs, which the busy rule counts until they expire, so N "had a game"): an
    // unanswered friend link of these users is expired, as its own expiry would do (lib/play/live-game.ts liveGameSql).
    await db.$executeRawUnsafe(
      `UPDATE games SET "expiresAt" = now() - interval '1 minute'
        WHERE status = 'WAITING_FOR_OPPONENT' AND mode IN ('ONLINE', 'FRIEND') AND "expiresAt" > now()
          AND ("whitePlayerId" IN (SELECT id FROM users WHERE lower(email) = ANY($1::text[]))
            OR "blackPlayerId" IN (SELECT id FROM users WHERE lower(email) = ANY($1::text[])))`,
      emails.map((e) => e.toLowerCase()),
    );
    if (rows.length === 0) return 0;
    const { abortGame } = await import("@repo/db/live");
    const sql = { $queryRaw: db.$queryRaw.bind(db), $executeRaw: db.$executeRaw.bind(db) };
    let ended = 0;
    for (const r of rows) if ((await abortGame(sql, { gameId: r.id, abortedBy: "stale", endedAt: new Date() })).aborted) ended++;
    return ended;
  });
}

/**
 * fix-r14 item 2: moves a live game's last activity (`lastMoveAt`) `msAgo` into the past, as if it had been joined then
 * (the stale rule counts from it). Returns the rows changed.
 */
export function backdateLastMove(ref: string, msAgo: number): Promise<number> {
  return withE2eDb((db) =>
    db.$executeRawUnsafe(`UPDATE games SET "lastMoveAt" = now() - ($2::int * interval '1 millisecond') WHERE "referenceId" = $1`, ref, msAgo),
  );
}

/** fix-r14 item 2: a game's status and `meta.abortedBy`. */
export function gameStatusOf(ref: string): Promise<{ status: string; abortedBy: string | null } | null> {
  return withE2eDb(async (db) => {
    const rows = await db.$queryRawUnsafe<{ status: string; abortedBy: string | null }[]>(
      `SELECT status::text AS status, meta->>'abortedBy' AS "abortedBy" FROM games WHERE "referenceId" = $1`,
      ref,
    );
    return rows[0] ?? null;
  });
}

/** fix-r14b item 5: a public tournament's legacy ref and slug (null when the database has none). */
export function publicTournament(): Promise<{ ref: string; slug: string | null } | null> {
  return withE2eDb(async (db) => {
    const rows = await db.$queryRawUnsafe<{ ref: string; slug: string | null }[]>(
      `SELECT "referenceId" AS ref, slug FROM tournaments WHERE visibility = 'PUBLIC' ORDER BY "createdAt" LIMIT 1`,
    );
    return rows[0] ?? null;
  });
}

/** fix-r15 item 2: a member's `currentPeriodEnd` (the "renewal being confirmed" state is an active plan past it). */
export function setPeriodEnd(email: string, at: Date): Promise<number> {
  return withE2eDb((db) =>
    db.$executeRawUnsafe(`UPDATE users SET "currentPeriodEnd" = $2::timestamp(3) WHERE lower(email) = lower($1)`, email, at.toISOString().replace("T", " ").replace("Z", "")),
  );
}

/** fix-r15 item 2: a member's subscription columns (to restore them). */
export function periodEndOf(email: string): Promise<Date | null> {
  return withE2eDb(async (db) => {
    const rows = await db.$queryRawUnsafe<{ end: Date | null }[]>(`SELECT "currentPeriodEnd" AS end FROM users WHERE lower(email) = lower($1)`, email);
    return rows[0]?.end ?? null;
  });
}
