// Round 10: the eval world's game claims, for debugging the coach's catalogue on a real game (local database only):
//   bin/r9-run.sh scripts/coach/real-eval/inspect.ts <worldKey> <A|B> [key regex] [ply]
// (No ply: the game's claims; a ply: the turn catalogue's claims at that ply.)
import { readFileSync } from "node:fs";
import { PrismaClient } from "@repo/db";
import { buildGameCatalogue, buildGameClaims } from "@repo/chess-analysis/coach/claims";
import { rawDb } from "../../../lib/games/snapshot.server";
import { loadCoachGame } from "../../../lib/coach/context.server";
import { poolEmail } from "../../../e2e/fixtures/users";

const [key, member, filter, plyArg] = process.argv.slice(2);
const url = process.env.DATABASE_URL ?? "";
if (!new RegExp(`@(127\\.0\\.0\\.1|localhost):${process.env.EVAL_PG_PORT ?? "56700"}/`).test(url)) throw new Error("refusing: local rc-coachcat-dev-pg only");
const world = JSON.parse(readFileSync(process.env.R9_EVAL_WORLD ?? "", "utf8")) as { keys: Record<string, string> };
const db = new PrismaClient({ datasourceUrl: url });
void (async () => {
  const rows = await db.$queryRaw<{ id: bigint }[]>`SELECT id FROM users WHERE email = ${poolEmail(member === "B" ? 22 : 23)}`;
  const id = rows[0]?.id ?? 0n;
  const g = await loadCoachGame(rawDb(db), { id }, world.keys[key ?? ""] ?? "");
  if (!g) throw new Error("no game");
  const claims = plyArg ? buildGameCatalogue(g.input, { ply: Number(plyArg), question: { kind: "typed", text: "" } }).claims : buildGameClaims(g.input);
  for (const c of claims) if (!filter || new RegExp(filter).test(c.key)) console.log(`${c.key} | ${c.text}`);
  await db.$disconnect();
})();
