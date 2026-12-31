/**
 * Home's rating lines on Postgres (phase-09 plan 4.9 Home rows, 9.1 "Home with the rating lines: +0 statements", R27).
 * A real member (P5's `bank-member` persona: games, analyses, cards) with a Chess.com link (P4's persona writer) and the
 * link's seed rows plays three rated Blitz games this week through the live path (rated-game.testkit: createMatchedGame
 * + finishGame with the P9 fragment, real CC0 game ends); the viewer is read with the one viewer statement. Then:
 *   - `play-hub-v3` on: stats.ratingLabel = {headline "Blitz <current>", week "Blitz <ratingBefore of the first rated
 *     Blitz game this week> → <current> since Monday"}, with exactly as many statements as with the flag off;
 *   - flag off: no ratingLabel at all (the P5 payload).
 * Skipped unless TEST_DATABASE_URL is set (a local Docker Postgres; never Neon).
 */
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { Prisma, PrismaClient } from "@repo/db";
import { HomeData } from "@repo/contracts/http/home";
import { writeP04Persona, type LedgerKeys } from "@repo/db/seed/p04-personas";
import { seedPlayerRatings } from "@repo/domain/ratings/seedPlayerRatings";
import { countQueries } from "../../test/helpers/query-counter";
import { installTestDeps } from "../../test/helpers/route-harness";
import { trainWorld, type Member } from "../../test/api/train/train-world";
import { deleteMembersAndGames, playRatedGame, realGameEnds } from "../../scripts/ratings/rated-game.testkit";
import type { Viewer } from "@/lib/auth/viewer";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const LOCAL = new Set(["localhost", "127.0.0.1", "::1", "postgres"]);
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const LEDGER: LedgerKeys = {
  emailHash: (e) => sha(`p9-home-int\n${e.trim().toLowerCase()}`),
  handleHash: (p, u, v) => `${v ? "v:" : "u:"}${sha(`p9-home-int\n${p}:${u}`)}`,
};
const SAVED: Record<string, string | undefined> = {};
const RUN = randomBytes(3).toString("hex");

describe("Home rating lines (Postgres, rated games this week)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const w = trainWorld(url ?? "");
  let db: PrismaClient;
  let me: Member;
  let opp: Member;
  const NOW = new Date();
  const firstBefore: number[] = [];

  /** The member's real viewer: the one viewer statement (by id, the provisioning re-read), mapped. */
  async function viewerOf(m: Member): Promise<Viewer> {
    const { readViewerRecordById, toViewer } = await import("@/lib/auth/viewer");
    const record = await readViewerRecordById(db, m.id);
    assert.ok(record, "viewer row");
    return toViewer(record, { now: NOW, paywallEnabled: false, catalog: {} });
  }

  async function home(m: Member, flag: "on" | "off") {
    process.env.FLAGS_OVERRIDE = `play-hub-v3:${flag}`;
    const { getHomeData } = await import("@/lib/home/home.server");
    const viewer = await viewerOf(m);
    const t = installTestDeps({ clock: NOW.getTime() });
    try {
      const q = await countQueries(() => getHomeData(viewer, NOW));
      return { data: HomeData.parse(q.result), statements: q.statements, writes: q.writes };
    } finally {
      t.restore();
    }
  }

  before(async () => {
    assert.ok(LOCAL.has(new URL(url!).hostname), "a local Postgres only");
    for (const [k, v] of Object.entries({ NEXT_PUBLIC_APP_ENV: "test", ALLOW_TEST_HOOKS: "1" })) {
      SAVED[k] = process.env[k];
      process.env[k] = v;
    }
    SAVED.FLAGS_OVERRIDE = process.env.FLAGS_OVERRIDE;
    SAVED.POSTHOG_FEATURE_FLAGS_KEY = process.env.POSTHOG_FEATURE_FLAGS_KEY;
    delete process.env.POSTHOG_FEATURE_FLAGS_KEY;
    await w.setup();
    db = new PrismaClient({ datasourceUrl: url });
    me = await w.member(`rl${RUN}`);
    await w.persona(me, "bank-member", NOW);
    await writeP04Persona(db, me.email, "connected-both", { now: NOW, ledger: LEDGER });
    await seedPlayerRatings(db, me.id); // the link's seed_ratings effect
    opp = await w.member(`ro${RUN}`);
    const ends = await realGameEnds(db);
    for (const [i, outcome] of (["WHITE", "BLACK", "WHITE"] as const).entries()) {
      const end = ends.find((g, k) => g.outcome === outcome && k >= i)!;
      const before = await db.$queryRaw<{ r: number }[]>(Prisma.sql`SELECT rating AS r FROM player_ratings WHERE "userId" = ${me.id} AND pool = 'BLITZ'`);
      firstBefore.push(Math.round(Number(before[0]!.r)));
      const g = await playRatedGame(db, db, { white: me, black: opp, initialSeconds: 300, incrementSeconds: 3, end });
      assert.equal(g.rated, true, `game ${i + 1} is rated (the pair cap allows 3 a day)`);
    }
  });

  after(async () => {
    for (const [k, v] of Object.entries(SAVED)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (db) {
      await deleteMembersAndGames(db, [opp?.id, me?.id].filter((x): x is bigint => typeof x === "bigint"));
      await db.$disconnect();
    }
    await w.teardown();
  });

  it("flag on: 'Blitz <current>' and '<first ratingBefore> → <current> since Monday', 0 extra statements, no writes", async () => {
    const off = await home(me, "off");
    const on = await home(me, "on");
    assert.equal(on.writes, 0);
    assert.equal(on.statements, off.statements, "the rating lines cost no statement (two columns on the h3 read)");
    const row = await db.$queryRaw<{ r: number; games: number }[]>(Prisma.sql`
      SELECT rating AS r, games FROM player_ratings WHERE "userId" = ${me.id} AND pool = 'BLITZ'`);
    const current = Math.round(Number(row[0]!.r));
    assert.equal(row[0]!.games, 3);
    const stored = await db.$queryRaw<{ before: number }[]>(Prisma.sql`
      SELECT gp."ratingBefore" AS before FROM game_players gp
       WHERE gp."userId" = ${me.id} AND gp.rated AND gp.source = 'REPLAY' ORDER BY gp."endedAt" LIMIT 1`);
    // The persona's imported Chess.com / Lichess games are "rated" on their site, with that site's rating as
    // ratingBefore: some ended this week too, and none of them may become the line's start.
    const imported = await db.$queryRaw<{ n: number }[]>(Prisma.sql`
      SELECT count(*)::int AS n FROM game_players WHERE "userId" = ${me.id} AND rated AND source <> 'REPLAY'`);
    assert.ok(imported[0]!.n > 0, "the persona has imported rated games");
    // The widened (h3) read over a window that holds them: imported rows come back unrated, ours rated.
    const { weekGamesSql } = await import("@/lib/home/home.server");
    const h3 = await db.$queryRaw<{ rated: boolean; ratingBefore: number | null; timeClass: string | null }[]>(
      weekGamesSql(me.id, new Date(NOW.getTime() - 120 * 86_400_000)),
    );
    const ours = h3.filter((r) => r.rated);
    assert.equal(ours.length, 3, "only our three rated games read as rated");
    assert.ok(h3.length > ours.length, "the imported rows are in the read, unrated");
    assert.equal(stored[0]!.before, firstBefore[0], "ratingBefore of the first rated game is the pre-game rating");
    // Blitz has the most rated games (3); the seeds of the other pools count 0. Fewer than 5 games: provisional.
    assert.deepEqual(on.data.stats.ratingLabel, {
      headline: `Blitz ${current}?`,
      week: `Blitz ${firstBefore[0]} → ${current} since Monday`,
    });
    assert.equal(on.data.stats.gamesThisWeek, off.data.stats.gamesThisWeek);
  });

  it("flag off: no ratingLabel (the P5 payload unchanged); the opponent (no seed, one pool) reads its own line", async () => {
    const off = await home(me, "off");
    assert.equal("ratingLabel" in off.data.stats, false);
    const theirs = await home(opp, "on");
    const row = await db.$queryRaw<{ r: number }[]>(Prisma.sql`SELECT rating AS r FROM player_ratings WHERE "userId" = ${opp.id} AND pool = 'BLITZ'`);
    assert.deepEqual(theirs.data.stats.ratingLabel, { headline: `Blitz ${Math.round(Number(row[0]!.r))}?`, week: `Blitz 1500 → ${Math.round(Number(row[0]!.r))} since Monday` });
  });
});
