// Round 11 eval world addition (the judge's run 10 on dev: B's "What was my best move this week?" answered "None of your
// analysed games from this week has a standout move" while B's review of the rated game cmxqq86sq (B Black, 16–17 Dec)
// says "Your finest move of the game was 10…Kg7"). On dev B had played several games after it; here four short games
// for EVAL B (pool user 22), finished after the rated game and too short to analyse (their analysis is SKIPPED), put the
// rated game below B's five newest finished games, as on dev. Idempotent by fixture key. Local throwaway Postgres only.
//   bin/r9-run.sh scripts/coach/real-eval/seed-r11.ts
import { INITIAL_FEN } from "@repo/chess-analysis/board";
import { Prisma, PrismaClient } from "@repo/db";
import { buildFixture } from "@repo/db/seed/builders";
import { ensureSeedUser, writeFixtures } from "@repo/db/seed/writer";
import { poolEmail } from "../../../e2e/fixtures/users";

const url = process.env.DIRECT_URL || process.env.DATABASE_URL || "";
if (!new RegExp(`@(127\\.0\\.0\\.1|localhost):${process.env.EVAL_PG_PORT ?? "56700"}/`).test(url) || /neon\.tech/.test(url)) throw new Error("refusing: not a local eval database");
const db = new PrismaClient({ datasourceUrl: url });

void (async () => {
  const rows = await db.$queryRaw<{ id: bigint; ref: string; name: string }[]>(Prisma.sql`SELECT id, "referenceId" AS ref, name FROM users WHERE email = ${poolEmail(22)}`);
  const B = rows[0];
  if (!B) throw new Error("run bin/r9-seed.sh first");
  const { member: opp } = await ensureSeedUser(db, { email: "r9-eval-opponent@replay-seed.invalid", code: "R9EVALOPP", googleId: "seed:r9-eval-opponent", name: "club_opponent", rating: 1550 }, true);
  if (!opp) throw new Error("opponent not created");
  const now = Date.now();
  const games: { key: string; moves: string[]; outcome: "WHITE" | "BLACK"; minutesAgo: number }[] = [
    { key: "r11-short-1", moves: ["e2e4", "e7e5"], outcome: "WHITE", minutesAgo: 17 },
    { key: "r11-short-2", moves: ["d2d4", "d7d5"], outcome: "WHITE", minutesAgo: 14 },
    { key: "r11-short-3", moves: ["c2c4", "e7e5"], outcome: "WHITE", minutesAgo: 11 },
    { key: "r11-short-4", moves: ["g1f3", "d7d5"], outcome: "WHITE", minutesAgo: 8 },
  ];
  const fixtures = games.map((x) =>
    buildFixture({ key: x.key, scope: B.ref, member: { id: B.id, ref: B.ref, name: B.name, rating: 1500 }, memberColor: "w", opponent: { kind: "member", member: { ...opp, rating: 1550 } }, mode: "ONLINE", startFen: INITIAL_FEN, moves: x.moves, tc: { initialSeconds: 180, incrementSeconds: 2 }, outcome: x.outcome, method: "RESIGNATION", completedAt: new Date(now - x.minutesAgo * 60_000), analysis: { kind: "none" }, tag: "r9-eval" }),
  );
  await writeFixtures(db, fixtures);
  console.log(`r11 short games written (${fixtures.map((f) => f.game.ref).join(" ")})`);
  await db.$disconnect();
})().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message.replace(/postgres(ql)?:\/\/\S+/g, "<db-url>") : "seed failed");
  process.exitCode = 1;
});
