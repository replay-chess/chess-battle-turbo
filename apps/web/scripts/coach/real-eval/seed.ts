// Round 9 evaluation world (coach): the five real member games the independent judge used in run 8
// (packages/chess-analysis/fixtures/coach/real-games.json) written for two local members through the P3 seed builders
// and writer, then analysed by the RUNNING analysis worker with real Stockfish (ANALYZE_GAME jobs, as a finished game
// enqueues them; no engine is mocked). Member B also gets the P6 `weak-member` persona first (real CC0 games, the bank
// and a READY weakness profile, through scripts/dev/personas.ts) so the general-thread questions have data.
//
//   EVAL A (pool user 23): the Pirc import (won, Black), cmxpp6v81 (lost, White), cmxpxj6it (won, White), and the most
//                          recent game cmxqq86sq (lost by resignation, White), analysed since round 11 (as on dev).
//   EVAL B (pool user 22): the persona games, the C54 Giuoco Pianissimo (White, draw) and cmxqq86sq as its opponent.
//
// Local throwaway Postgres only (the guard refuses any other host). Run from apps/web with the stack env loaded:
//   npx tsx scripts/coach/real-eval/seed.ts            (writes, enqueues, waits for the worker)
// Prints counts and game refs only.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { INITIAL_FEN } from "@repo/chess-analysis/board";
import { JOB_PRIORITY } from "@repo/contracts/internal/jobs";
import { Prisma, PrismaClient } from "@repo/db";
import { enqueueAnalysisSql } from "@repo/db/jobs";
import { buildFixture, type SeedFixture, type SeedMember } from "@repo/db/seed/builders";
import { ensureSeedUser, writeFixtures } from "@repo/db/seed/writer";
import { poolEmail } from "../../../e2e/fixtures/users";
import { loadWorkerKick } from "../../dev/p06-deps";

const here = path.dirname(fileURLToPath(import.meta.url));
const GAMES = JSON.parse(readFileSync(path.resolve(here, "../../../../../packages/chess-analysis/fixtures/coach/real-games.json"), "utf8")) as {
  games: { ref: string; label: string; moves: string }[];
};

const url = process.env.DIRECT_URL || process.env.DATABASE_URL || "";
if (!new RegExp(`@(127\\.0\\.0\\.1|localhost):${process.env.EVAL_PG_PORT ?? "56700"}/`).test(url) || /neon\.tech/.test(url)) throw new Error("refusing: not the local rc-coachcat-dev-pg database");
const db = new PrismaClient({ datasourceUrl: url });

const emailA = poolEmail(23);
const emailB = poolEmail(22);

async function member(email: string): Promise<SeedMember> {
  const rows = await db.$queryRaw<{ id: bigint; ref: string; name: string }[]>(Prisma.sql`SELECT id, "referenceId" AS ref, name FROM users WHERE email = ${email}`);
  if (!rows[0]) throw new Error(`no users row for a pool user; run rows.mts first`);
  return { id: rows[0].id, ref: rows[0].ref, name: rows[0].name, rating: 1500 };
}

const movesOf = (ref: string) => {
  const g = GAMES.games.find((x) => x.ref === ref);
  if (!g) throw new Error(`no game ${ref} in real-games.json`);
  return g.moves.split(" ");
};

const now = Date.now();
const ago = (minutes: number) => new Date(now - minutes * 60_000);

async function main(): Promise<void> {
  const A = await member(emailA);
  const B = await member(emailB);
  const { member: opp } = await ensureSeedUser(db, { email: "r9-eval-opponent@replay-seed.invalid", code: "R9EVALOPP", googleId: "seed:r9-eval-opponent", name: "club_opponent", rating: 1550 }, true);
  if (!opp) throw new Error("opponent not created");
  const opponent = { ...opp, rating: 1550 };
  const tc = { initialSeconds: 600, incrementSeconds: 0 };
  const blitz = { initialSeconds: 180, incrementSeconds: 2 };
  const fixtures: { f: SeedFixture; analyse: boolean }[] = [
    // A's games, oldest first.
    {
      f: buildFixture({ key: "r9-pirc", scope: A.ref, member: A, memberColor: "b", opponent: { kind: "member", member: opponent }, mode: "ONLINE", startFen: INITIAL_FEN, moves: movesOf("cmwks24r7kjuz8"), tc, outcome: "BLACK", method: "RESIGNATION", completedAt: ago(60 * 30), analysis: { kind: "none" }, tag: "r9-eval" }),
      analyse: true,
    },
    {
      f: buildFixture({ key: "r9-italian-loss", scope: A.ref, member: A, memberColor: "w", opponent: { kind: "member", member: opponent }, mode: "ONLINE", startFen: INITIAL_FEN, moves: movesOf("cmxpp6v81"), tc, outcome: "BLACK", method: "RESIGNATION", completedAt: ago(60 * 20), analysis: { kind: "none" }, tag: "r9-eval" }),
      analyse: true,
    },
    {
      f: buildFixture({ key: "r9-casual-win", scope: A.ref, member: A, memberColor: "w", opponent: { kind: "member", member: opponent }, mode: "ONLINE", startFen: INITIAL_FEN, moves: movesOf("cmxpxj6it"), tc, outcome: "WHITE", method: "RESIGNATION", completedAt: ago(60 * 10), analysis: { kind: "none" }, tag: "r9-eval" }),
      analyse: true,
    },
    // B's C54 game (B White), a draw by agreement.
    {
      f: buildFixture({ key: "r9-c54", scope: B.ref, member: B, memberColor: "w", opponent: { kind: "member", member: opponent }, mode: "ONLINE", startFen: INITIAL_FEN, moves: movesOf("cmx8dwallo"), tc, outcome: "DRAW", method: "AGREEMENT", completedAt: ago(60 * 5), analysis: { kind: "none" }, tag: "r9-eval" }),
      analyse: true,
    },
    // The most recent game of both: A (White) resigned against B; NOT analysed (item G).
    {
      f: buildFixture({ key: "r9-rated-last", scope: A.ref, member: A, memberColor: "w", opponent: { kind: "member", member: { ...B, rating: 1700 } }, mode: "ONLINE", startFen: INITIAL_FEN, moves: movesOf("cmxqq86sq"), tc: blitz, outcome: "BLACK", method: "RESIGNATION", completedAt: ago(30), analysis: { kind: "none" }, tag: "r9-eval" }),
      // Round 11: analysed, as on dev (the judge's run 10: B's review of this game names "Your finest move of the game
      // was 10…Kg7"; A's last game is the analysed 9.Nxg5 game, as in round 10's world).
      analyse: true,
    },
  ];
  await writeFixtures(db, fixtures.map((x) => x.f));
  const refs = fixtures.map((x) => x.f.game.ref);
  const ids = new Map((await db.$queryRaw<{ id: bigint; ref: string }[]>(Prisma.sql`SELECT id, "referenceId" AS ref FROM games WHERE "referenceId" IN (${Prisma.join(refs)})`)).map((r) => [r.ref, r.id] as const));
  for (const x of fixtures.filter((y) => y.analyse)) {
    const gameId = ids.get(x.f.game.ref)!;
    await db.$queryRaw(enqueueAnalysisSql({ gameId, gameRef: x.f.game.ref, priority: JOB_PRIORITY.GAME_ENDED, reason: "live_end" }));
  }
  const kick = await loadWorkerKick();
  const deadline = Date.now() + 40 * 60_000;
  for (;;) {
    await kick();
    const rows = await db.$queryRaw<{ ref: string; status: string }[]>(Prisma.sql`SELECT "referenceId" AS ref, "analysisStatus"::text AS status FROM games WHERE "referenceId" IN (${Prisma.join(refs)})`);
    const left = rows.filter((r) => r.status === "QUEUED" || r.status === "RUNNING");
    if (left.length === 0) break;
    if (Date.now() > deadline) throw new Error(`timed out: ${left.length} game(s) still being analysed`);
    await new Promise((r) => setTimeout(r, 5_000));
  }
  const out = {
    a: { email: "E2E_POOL_23_EMAIL", userId: A.id.toString(), ref: A.ref },
    b: { email: "E2E_POOL_22_EMAIL", userId: B.id.toString(), ref: B.ref },
    games: Object.fromEntries(fixtures.map((x) => [x.f.game.ref, { key: x.f.game.ref, analysed: x.analyse }])),
    keys: Object.fromEntries(fixtures.map((x, i) => [["pirc", "italianLoss", "casualWin", "c54", "ratedLast"][i]!, x.f.game.ref])),
  };
  const target = process.env.R9_EVAL_WORLD ?? path.join(process.cwd(), "test-results", "r9-eval-world.json");
  writeFileSync(target, JSON.stringify(out, null, 1));
  const status = await db.$queryRaw<{ ref: string; status: string }[]>(Prisma.sql`SELECT "referenceId" AS ref, "analysisStatus"::text AS status FROM games WHERE "referenceId" IN (${Prisma.join(refs)})`);
  console.log(`r9 eval world: ${status.map((s) => `${s.ref}=${s.status}`).join(" ")} → ${target}`);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message.replace(/postgres(ql)?:\/\/\S+/g, "<db-url>") : "seed failed");
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
