// Round 10 eval world addition (the judge's run 9 #31: B's last game was too short to analyse, its analysis SKIPPED):
// one 2-ply game for EVAL B (pool user 22, White, resigned after 1.e4 d5), finished now, never analysed (plyCount below
// ANALYSIS_MIN_PLIES: the effective status is SKIPPED). Idempotent by its fixture key. Local throwaway Postgres only.
//   bin/r9-run.sh scripts/coach/real-eval/seed-r10.ts
import { INITIAL_FEN } from "@repo/chess-analysis/board";
import { Prisma, PrismaClient } from "@repo/db";
import { buildFixture } from "@repo/db/seed/builders";
import { ensureSeedUser, writeFixtures } from "@repo/db/seed/writer";
import { poolEmail } from "../../../e2e/fixtures/users";

const url = process.env.DIRECT_URL || process.env.DATABASE_URL || "";
if (!new RegExp(`@(127\\.0\\.0\\.1|localhost):${process.env.EVAL_PG_PORT ?? "56700"}/`).test(url) || /neon\.tech/.test(url)) throw new Error("refusing: not the local rc-coachcat-dev-pg database");
const db = new PrismaClient({ datasourceUrl: url });

void (async () => {
  const rows = await db.$queryRaw<{ id: bigint; ref: string; name: string }[]>(Prisma.sql`SELECT id, "referenceId" AS ref, name FROM users WHERE email = ${poolEmail(22)}`);
  const B = rows[0];
  if (!B) throw new Error("run bin/r9-seed.sh first");
  const { member: opp } = await ensureSeedUser(db, { email: "r9-eval-opponent@replay-seed.invalid", code: "R9EVALOPP", googleId: "seed:r9-eval-opponent", name: "club_opponent", rating: 1550 }, true);
  if (!opp) throw new Error("opponent not created");
  const f = buildFixture({ key: "r10-short", scope: B.ref, member: { id: B.id, ref: B.ref, name: B.name, rating: 1500 }, memberColor: "w", opponent: { kind: "member", member: { ...opp, rating: 1550 } }, mode: "ONLINE", startFen: INITIAL_FEN, moves: ["e2e4", "d7d5"], tc: { initialSeconds: 180, incrementSeconds: 2 }, outcome: "BLACK", method: "RESIGNATION", completedAt: new Date(), analysis: { kind: "none" }, tag: "r9-eval" });
  await writeFixtures(db, [f]);
  console.log(`r10 short game written (${f.game.ref})`);
  await db.$disconnect();
})().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message.replace(/postgres(ql)?:\/\/\S+/g, "<db-url>") : "seed failed");
  process.exitCode = 1;
});
