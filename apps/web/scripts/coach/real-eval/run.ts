// Round 9 real-game evaluation (manual; never in CI): the judge's 38 run-8 questions (./questions.ts) asked through the
// coach's REAL route handlers (CO-3 `POST /api/coach/messages`: auth stubbed by the route harness, everything else as
// deployed) on the local eval world (./seed.ts: the five real games analysed by the running worker with real Stockfish),
// with the engine calls on that worker and the REAL OpenRouter model (the key comes from the live.sh wrapper and is
// never printed). Each eval run starts from empty coach threads and usage for the two eval members.
//
// Writes `--json <file>`: one row per question (every frame's time, the sentences, counted, the server's stage
// timings), and `<file>.packet.json`: what the blind scorer sees (question, position, the thread's two previous
// answers, the answer) and nothing else.
//   ~/.config/replay-chess/build/coach-cat/bin/r9-live.sh <tag> [--only 1,2,3]
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Chess } from "chess.js";
import { Prisma, PrismaClient } from "@repo/db";
import { poolEmail } from "../../../e2e/fixtures/users";
import { askWorld, engineWorker, type Member } from "../../../test/api/coach/ask-world";
import { repeatedAtoms, repetitionAtoms } from "@repo/chess-analysis/coach/answer";
import { R8_QUESTIONS, type EvalQuestion } from "./questions";

const here = path.dirname(fileURLToPath(import.meta.url));
const REAL = JSON.parse(readFileSync(path.resolve(here, "../../../../../packages/chess-analysis/fixtures/coach/real-games.json"), "utf8")) as { games: { ref: string; moves: string }[] };
const SOURCE: Record<NonNullable<EvalQuestion["game"]>, { ref: string; color: "w" | "b"; label: string }> = {
  italianLoss: { ref: "cmxpp6v81", color: "w", label: "Italian Game, member White, lost by resignation" },
  pirc: { ref: "cmwks24r7kjuz8", color: "b", label: "Pirc Defence, member Black, won (opponent resigned)" },
  c54: { ref: "cmx8dwallo", color: "w", label: "Italian Game C54 Giuoco Pianissimo, member White, drawn" },
};

export type EvalRow = {
  id: string;
  account: string;
  question: string;
  kind: string;
  game: string | null;
  ply: number;
  status: number;
  sentences: string[];
  fallback: string | null;
  firstSentenceMs: number | null;
  totalMs: number;
  counted: boolean | null;
  replay: boolean;
  model: string | null;
  phases: string[];
  timing: Record<string, unknown> | null;
  /** Round 10 (item 4): the automatic repetition check (sentences that repeat the last two answers or this one). */
  repeats?: string[];
  error?: string;
};

/**
 * Round 10 (item 4): the eval's automatic repetition check. A sentence repeats when it asserts again (same quoted line,
 * same attack or defence, six words naming a square or move, or only an evaluation already given) something said
 * earlier in the same answer, or in the thread's previous two answers; the answer's first sentence (the direct
 * answer's lead) is exempt from the cross-answer test. A reused answer ("Same answer as before") is not checked.
 */
export function repetitionOf(sentences: readonly string[], previous: readonly string[]): string[] {
  const own = new Set<string>();
  const cross = new Set(previous.flatMap((x) => repetitionAtoms(x)));
  const out: string[] = [];
  sentences.forEach((s, i) => {
    const within = repeatedAtoms(s, own);
    const before = i === 0 ? [] : repeatedAtoms(s, cross);
    if (within.length > 0) out.push(`#${i + 1} within: ${within.slice(0, 2).join(", ")}`);
    else if (before.length > 0) out.push(`#${i + 1} earlier answer: ${before.slice(0, 2).join(", ")}`);
    for (const a of repetitionAtoms(s)) own.add(a);
  });
  return out;
}

function position(q: EvalQuestion): { fen: string; sideToMove: string; memberColor: string; movesSoFar: string; game: string } | null {
  if (!q.game) return null;
  const src = SOURCE[q.game];
  const uci = (REAL.games.find((g) => g.ref === src.ref)?.moves ?? "").split(" ");
  const c = new Chess();
  const san: string[] = [];
  for (const [i, u] of uci.slice(0, q.ply).entries()) {
    const m = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
    san.push(i % 2 === 0 ? `${i / 2 + 1}.${m.san}` : m.san);
  }
  return { fen: c.fen(), sideToMove: c.turn() === "w" ? "White" : "Black", memberColor: src.color === "w" ? "White" : "Black", movesSoFar: san.join(" "), game: src.label };
}

export async function runRealEval(argv: readonly string[]): Promise<void> {
  const url = process.env.DATABASE_URL ?? "";
  if (!new RegExp(`@(127\\.0\\.0\\.1|localhost):${process.env.EVAL_PG_PORT ?? "56700"}/`).test(url) || /neon\.tech/.test(url)) throw new Error("refusing: the eval runs only on the local rc-coachcat-dev-pg database");
  const worldFile = process.env.R9_EVAL_WORLD;
  if (!worldFile) throw new Error("R9_EVAL_WORLD is not set (bin/r9-live.sh sets it)");
  const world = JSON.parse(readFileSync(worldFile, "utf8")) as { keys: Record<string, string> };
  const onlyArg = argv.indexOf("--only");
  const only = onlyArg > 0 ? new Set((argv[onlyArg + 1] ?? "").split(",")) : null;
  const outArg = argv.indexOf("--json");
  const out = outArg > 0 ? (argv[outArg + 1] as string) : path.join(process.cwd(), "test-results", "r9-eval.json");

  const db = new PrismaClient({ datasourceUrl: url });
  const memberOf = async (email: string): Promise<Member> => {
    const r = await db.$queryRaw<{ id: bigint; ref: string; name: string; tz: string | null }[]>(Prisma.sql`SELECT id, "referenceId" AS ref, name, "timeZone" AS tz FROM users WHERE email = ${email}`);
    if (!r[0]) throw new Error("an eval member is missing: run bin/r9-seed.sh");
    return { id: r[0].id, ref: r[0].ref, email, name: r[0].name, timeZone: r[0].tz ?? "UTC" };
  };
  const members = { A: await memberOf(poolEmail(23)), B: await memberOf(poolEmail(22)) };
  const ids = [members.A.id, members.B.id];
  // A clean slate: no thread history, no usage (the quota), no reuse from an earlier eval run.
  await db.$executeRaw(Prisma.sql`DELETE FROM coach_messages WHERE "threadId" IN (SELECT id FROM coach_threads WHERE "userId" IN (${Prisma.join(ids)}))`);
  await db.$executeRaw(Prisma.sql`DELETE FROM coach_threads WHERE "userId" IN (${Prisma.join(ids)})`);
  await db.$executeRaw(Prisma.sql`DELETE FROM coach_usage_days WHERE "userId" IN (${Prisma.join(ids)})`);
  // Round 11 (scoring): what the judge could see elsewhere in the app for a general-thread question (the member's games
  // of the last 7 days with their moves and their reviews' summary), so a blind scorer can check "your last game" and
  // "your best move this week" claims instead of taking them on trust.
  const memberGames = async (m: Member) => {
    const rows = await db.$queryRaw<{ ended: Date; color: string; result: string | null; method: string | null; moves: string | null; status: string; summary: unknown }[]>(Prisma.sql`
      SELECT gp."endedAt" AS ended, gp.color, gp.result::text AS result, g."endMethod"::text AS method, g.moves, g."analysisStatus"::text AS status, pr.content -> 'summary' AS summary
        FROM game_players gp JOIN games g ON g.id = gp."gameId" LEFT JOIN player_reviews pr ON pr."gameId" = gp."gameId" AND pr.color = gp.color
       WHERE gp."userId" = ${m.id} AND gp."endedAt" IS NOT NULL AND gp."endedAt" >= now() - interval '7 days'
       ORDER BY gp."endedAt" DESC LIMIT 12`);
    return rows.map((r) => {
      const c = new Chess();
      const san: string[] = [];
      for (const [i, u] of (r.moves ?? "").split(" ").filter(Boolean).entries()) {
        try {
          const mv = c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
          san.push(i % 2 === 0 ? `${i / 2 + 1}.${mv.san}` : mv.san);
        } catch {
          break;
        }
      }
      const summary = Array.isArray(r.summary) ? (r.summary as { t?: string }[]).map((x) => x.t ?? "").join(" ") : null;
      return { ended: r.ended.toISOString(), memberColor: r.color === "b" ? "Black" : "White", result: r.result, endMethod: r.method, analysis: r.status, moves: san.join(" "), reviewSummary: summary };
    });
  };
  const facts = { A: await memberGames(members.A), B: await memberGames(members.B) };
  await db.$disconnect();

  const w = askWorld(url);
  await w.setup({ engine: engineWorker() });
  let lastTiming: Record<string, unknown> | null = null;
  (await import("../../../lib/coach/ask.server")).setCoachTimingSink((t) => {
    lastTiming = t;
  });
  // Without a key (bin/r9-run.sh, no live run spent): the mock provider, which picks claims from the catalogue; the
  // server's direct answer, the engine work and the timings are the real ones.
  const live = !!process.env.OPENROUTER_API_KEY;
  const llmEnv: Record<string, string | undefined> = !live ? { COACH_LLM_PROVIDER: "mock" } : {
    COACH_LLM_PROVIDER: "openrouter",
    OPENROUTER_BASE_URL: undefined,
    OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
    COACH_CHAT_MODEL: process.env.COACH_CHAT_MODEL,
    COACH_TEXT_MODEL: process.env.COACH_TEXT_MODEL,
    COACH_MODEL_PRICES: process.env.COACH_MODEL_PRICES,
  };
  const rows: EvalRow[] = [];
  const packet: unknown[] = [];
  const threadAnswers = new Map<string, string[]>();
  const threadSentences = new Map<string, string[][]>();
  for (const q of R8_QUESTIONS) {
    if (only && !only.has(q.id)) continue;
    const gameRef = q.game ? world.keys[q.game] : undefined;
    const body = {
      clientId: randomUUID(),
      scope: q.game ? "game" : "general",
      ...(q.game ? { gameRef, ply: q.ply } : {}),
      kind: q.kind,
      ...(q.chipKey ? { chipKey: q.chipKey } : {}),
      ...(q.whatIfUci ? { whatIfUci: q.whatIfUci } : {}),
      question: q.text,
    };
    const t0 = performance.now();
    lastTiming = null;
    const row: EvalRow = { id: q.id, account: q.account, question: q.text, kind: q.kind, game: q.game, ply: q.ply, status: 0, sentences: [], fallback: null, firstSentenceMs: null, totalMs: 0, counted: null, replay: false, model: null, phases: [], timing: null };
    try {
      const r = await w.ask(members[q.account], body, {
        env: llmEnv,
        flags: "coach:on,weakness:on",
        onFrame: (f) => {
          const ms = Math.round(performance.now() - t0);
          const d = f.data as Record<string, unknown>;
          if (f.event === "sentence") {
            row.sentences.push(String(d.text));
            row.firstSentenceMs ??= ms;
          } else if (f.event === "meta") {
            row.replay = d.replay === true;
            row.model = typeof d.model === "string" ? d.model : null;
          } else if (f.event === "status") row.phases.push(`${ms}ms ${String(d.phase)}${d.label ? ` (${String(d.label)})` : ""}`);
          else if (f.event === "fallback") row.fallback = String(d.text);
          else if (f.event === "done") row.counted = d.counted === true;
        },
      });
      row.status = r.status;
      if (r.status !== 200) row.error = r.text.slice(0, 300);
      row.timing = lastTiming;
    } catch (err) {
      row.error = err instanceof Error ? err.message.slice(0, 300) : "error";
    }
    row.totalMs = Math.round(performance.now() - t0);
    rows.push(row);
    const thread = `${q.account}:${q.game ?? "general"}`;
    const prev = threadAnswers.get(thread) ?? [];
    row.repeats = row.replay ? [] : repetitionOf(row.sentences, (threadSentences.get(thread) ?? []).slice(-2).flat());
    threadSentences.set(thread, [...(threadSentences.get(thread) ?? []), row.sentences]);
    const answer = [...row.sentences, ...(row.fallback ? [row.fallback] : [])].join(" ");
    packet.push({ id: q.id, scored: q.scored, question: q.text, how: `${q.kind === "whatif" ? "played on the board as a what-if" : q.kind === "chip" ? "a suggested question chip" : "typed"}${row.replay ? "; the same question was asked before at this position, so the coach showed its earlier answer again under the caption \"Same answer as before\" (not counted)" : ""}`, context: q.game ? position(q) : { thread: "the member's general coach thread (recent games, weakness profile, training)", memberGamesThisWeek: facts[q.account], now: new Date().toISOString() }, previousAnswersInThisThread: prev.slice(-2), answer });
    threadAnswers.set(thread, [...prev, answer]);
    console.log(`#${q.id.padEnd(3)} ${String(row.status).padEnd(4)} first ${String(row.firstSentenceMs ?? "-").padStart(6)} ms total ${String(row.totalMs).padStart(6)} ms counted ${row.counted} ${row.replay ? "replay " : ""}${row.model ?? ""}`);
    console.log(`     ? ${q.text}`);
    for (const s of row.sentences) console.log(`     > ${s}`);
    if (row.fallback) console.log(`     F ${row.fallback}`);
    if (row.error) console.log(`     ! ${row.error}`);
    if (row.repeats && row.repeats.length > 0) console.log(`     R ${row.repeats.join(" | ")}`);
    if (row.timing) console.log(`     t ${JSON.stringify(row.timing)}`);
  }
  await w.teardown();
  const firsts = rows.map((r) => r.firstSentenceMs).filter((x): x is number => x !== null).sort((a, b) => a - b);
  const median = firsts.length ? firsts[Math.floor((firsts.length - 1) / 2)] : null;
  const answered = rows.filter((r) => r.sentences.length > 0 && !r.replay);
  const clean = answered.filter((r) => (r.repeats ?? []).length === 0).length;
  console.log(`\n${rows.length} questions; median first sentence ${median ?? "-"} ms; over 8 s: ${firsts.filter((x) => x > 8000).length}; max ${firsts[firsts.length - 1] ?? "-"} ms`);
  console.log(`repetition-free (automatic check): ${clean}/${answered.length} = ${answered.length ? Math.round((100 * clean) / answered.length) : 0}%`);
  writeFileSync(out, JSON.stringify(rows, null, 1));
  writeFileSync(`${out}.packet.json`, JSON.stringify(packet, null, 1));
}
