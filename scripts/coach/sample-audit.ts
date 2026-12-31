/**
 * sample-audit (phase-07 plan §12.4 "Monthly audit", R-QA-01): samples coach answers by ref and re-audits them for a
 * human spot-check. The owner runs it locally once a month against production with a read-only connection; the
 * output goes to stdout only and is never committed (the script writes no file).
 *
 * For each sampled answer (a COMPLETE coach message written by a model: stored replays and templates are left out) it:
 *   1. rebuilds the facts the pipeline had, from the same rows and with the same loaders CO-3 uses
 *      (apps/web/lib/coach/context.server.ts `loadCoachGame` / `loadRecentGames`, persist.server.ts `loadBankStats`);
 *   2. re-verifies every stored sentence (PKG/chess-analysis verifier, the build's canary);
 *   3. splits each sentence into atomic claims (the verifier's own extraction: moves, relations, material, numbers,
 *      severities, evals, mates, openings) and lists the clauses that carry no claim the verifier can read — the
 *      positional and strategic statements a human must judge.
 * Re-verification has limits it reports instead of hiding: tool results (engine lines a tool returned mid-answer) and a
 * what-if's engine reply are not stored, so a sentence that leaned on one may fail now and is marked "needs a look".
 *
 * Read-only by construction: every statement runs inside one `READ ONLY` transaction (Postgres refuses any write in
 * it). Only the database host is printed, never the URL.
 *
 *   cd apps/web
 *   DATABASE_URL=<read-only connection> npx tsx ../../scripts/coach/sample-audit.ts [--sample 50] [--days 30] [--seed 0.42]
 *   DATABASE_URL=… npx tsx ../../scripts/coach/sample-audit.ts --refs <messageRef>,<messageRef>
 * Exit: 0 every sentence re-verified · 1 at least one sentence needs a look · 2 usage error.
 */
import * as nodeModule from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { buildGeneralScope, buildVerifyScope, type GeneralInput, type QuestionKind, type WhatIfInput } from "../../packages/chess-analysis/src/coach/facts";
import { extractClaims, verifySentence, type VerifyScope } from "../../packages/chess-analysis/src/verify/index";
import { createPrismaClient, Prisma, type PrismaClient } from "../../packages/db/src/index";
import { parseSentences } from "../../packages/db/src/json/coach";

// The web loaders import modules that start with `import "server-only"`, a bundler guard with no meaning in a CLI.
const SERVER_ONLY_STUB = "data:text/javascript,export%20%7B%7D";
nodeModule.registerHooks({
  resolve: (specifier, context, next) => (specifier === "server-only" ? { url: SERVER_ONLY_STUB, shortCircuit: true } : next(specifier, context)),
});

export const DEFAULT_SAMPLE = 50;
export const MAX_SAMPLE = 500;
export const DEFAULT_DAYS = 30;

export class SampleAuditUsageError extends Error {
  override name = "SampleAuditUsageError";
}

/** One sampled answer as stored (the COACH row, its question and its thread). */
export type AuditRow = {
  ref: string;
  sentences: unknown;
  model: string | null;
  promptVersion: number | null;
  toolRounds: number | null;
  regenerated: boolean;
  createdAt: Date;
  questionKind: string | null;
  question: string | null;
  ply: number | null;
  whatIfUci: string | null;
  chipKey: string | null;
  threadKind: string;
  userId: bigint;
  gameRef: string | null;
};

const ROW_COLUMNS = Prisma.sql`
  m."referenceId" AS ref, m.sentences, m.model, m."promptVersion", m."toolRounds", m.regenerated, m."createdAt",
  q.kind::text AS "questionKind", q.text AS question, q.ply, q."whatIfUci", q."chipKey",
  t.kind::text AS "threadKind", t."userId", g."referenceId" AS "gameRef"`;

const ROW_FROM = Prisma.sql`
  FROM coach_messages m
  JOIN coach_threads t ON t.id = m."threadId"
  LEFT JOIN coach_messages q ON q.id = m."questionId"
  LEFT JOIN games g ON g.id = t."gameId"`;

/** Model answers only: COMPLETE COACH rows with sentences, not a stored replay or a template. */
const MODEL_ANSWER = Prisma.sql`m.role = 'COACH' AND m.status = 'COMPLETE' AND m.sentences IS NOT NULL
   AND coalesce(m.model, '') NOT IN ('', 'stored', 'template')`;

/** A random sample of the last `days` days (BRIN on createdAt), reproducible with `seed` in [-1, 1]. */
export function sampleSql(n: number, days: number): Prisma.Sql {
  return Prisma.sql`
    SELECT ${ROW_COLUMNS} ${ROW_FROM}
     WHERE ${MODEL_ANSWER} AND m."createdAt" >= now() - make_interval(days => ${days}::int)
     ORDER BY random()
     LIMIT ${n}`;
}

export function refsSql(refs: readonly string[]): Prisma.Sql {
  return Prisma.sql`
    SELECT ${ROW_COLUMNS} ${ROW_FROM}
     WHERE ${MODEL_ANSWER} AND m."referenceId" = ANY(${[...refs]}::text[])
     ORDER BY m."createdAt"`;
}

// ── Claims ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** The atomic claims the verifier reads in a text, as short labels ("move Rxf5", "eval +2.7", "hanging f5"). */
export function claimsOf(text: string): string[] {
  const c = extractClaims(text);
  const out: string[] = [];
  for (const t of c.sans) out.push(`move ${t.number ? `${t.number.n}${t.number.side === "w" ? "." : "…"}` : ""}${t.san}`);
  for (const w of c.wordMoves) out.push(`move ${c.text.slice(w.start, w.end).trim()}`);
  for (const r of c.relations) out.push(`${r.negated ? "not " : ""}${r.kind}: ${r.text.trim()}`);
  for (const m of c.material) out.push(`material: ${m.text.trim()}`);
  for (const n of c.numbers) out.push(`number ${n.text.trim()}`);
  for (const v of c.severities) out.push(`severity ${v.negated ? "not " : ""}${v.word}`);
  for (const e of c.evals) out.push(`eval: ${e.text.trim()}`);
  for (const m of c.mates) out.push(`mate: ${m.text.trim()}`);
  for (const o of c.openings) out.push(`opening ${o.phrase}`);
  for (const l of c.leaks) out.push(`leak (${l.kind})`);
  return out;
}

/** Clauses of a sentence (commas, semicolons, colons, dashes and the joining words a coach sentence uses). */
export function clausesOf(sentence: string): string[] {
  return sentence
    .split(/\s*[;:—–]\s*|,\s+|\s+(?:but|and then|and|so|while|because|since|which)\s+/iu)
    .map((s) => s.trim().replace(/[.!?…]+$/u, ""))
    .filter((s) => s.split(/\s+/).length >= 3);
}

export type SentenceAudit = {
  text: string;
  ok: boolean;
  rules: string[];
  reasons: string[];
  claims: string[];
  /** Clauses with no claim the verifier reads: for a human. */
  unchecked: string[];
};

export function auditSentence(text: string, scope: VerifyScope | null): SentenceAudit {
  const v = scope ? verifySentence(text, scope) : null;
  const claims = claimsOf(text);
  const unchecked = clausesOf(text).filter((clause) => claimsOf(clause).length === 0);
  return {
    text,
    ok: v?.ok ?? false,
    rules: v && !v.ok ? v.failures.map((f) => f.rule) : [],
    reasons: v && !v.ok ? v.failures.map((f) => `${f.rule} ${f.token}: ${f.reason}`) : scope ? [] : ["the facts could not be rebuilt"],
    claims,
    unchecked,
  };
}

// ── Scope from the rows ──────────────────────────────────────────────────────────────────────────────────────────
type Tx = Pick<PrismaClient, "$queryRaw">;

export type AnswerAudit = {
  ref: string;
  thread: "GAME" | "GENERAL" | string;
  questionKind: string | null;
  question: string | null;
  ply: number | null;
  model: string | null;
  promptVersion: number | null;
  toolRounds: number;
  regenerated: boolean;
  createdAt: string;
  /** Why the facts could not be rebuilt (game deleted, still analysing…), else null. */
  noScope: string | null;
  /** Things re-verification cannot see (tool results, the what-if reply). */
  limits: string[];
  sentences: SentenceAudit[];
};

async function scopeOf(tx: Tx, row: AuditRow): Promise<{ scope: VerifyScope | null; noScope: string | null; limits: string[] }> {
  const ctx = await import("../../apps/web/lib/coach/context.server");
  const { loadBankStats } = await import("../../apps/web/lib/coach/persist.server");
  const { PROMPT_CANARY } = await import("../../apps/web/lib/coach/prompts/system-v1");
  const limits: string[] = [];
  if ((row.toolRounds ?? 0) > 0) limits.push(`${row.toolRounds} tool round(s): their engine lines are not stored`);
  const kind = (row.questionKind?.toLowerCase() ?? "typed") as QuestionKind;
  const question = { kind, text: row.question ?? "" };
  const ply = row.ply ?? 0;
  const whatIf: WhatIfInput | null = row.whatIfUci ? { uci: row.whatIfUci, replyPv: [], eval: null } : null;
  if (whatIf) limits.push("what-if: the engine's reply is not stored");
  const viewer = { id: row.userId };
  if (row.threadKind === "GAME") {
    if (!row.gameRef) return { scope: null, noScope: "the game is gone", limits };
    const game = await ctx.loadCoachGame(tx, viewer, row.gameRef);
    if (!game) return { scope: null, noScope: "the game is gone or not finished", limits };
    return { scope: buildVerifyScope(game.input, { ply, question, whatIf }, { canary: PROMPT_CANARY }), noScope: null, limits };
  }
  if (row.threadKind === "GENERAL") {
    // The member's games and bank as of the answer (games finished later can still be in the list: a known limit).
    const [recent, bank] = await Promise.all([ctx.loadRecentGames(tx, viewer, row.createdAt, 5), loadBankStats(tx, row.userId, row.createdAt)]);
    const latest = recent.games[0] ?? null;
    const plyView = ctx.generalPlyView(latest, recent.bestThisWeek);
    const input: GeneralInput = { recentGames: recent.games.map(ctx.recentGameInput), weakness: null, bank };
    const askedFen = plyView?.position.fen ?? "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    if (whatIf) limits.push("general what-if: re-verified without the line");
    return { scope: buildGeneralScope(input, askedFen, latest?.userColor ?? "w", { canary: PROMPT_CANARY }), noScope: null, limits };
  }
  return { scope: null, noScope: `thread kind ${row.threadKind} is not audited`, limits };
}

export async function auditRow(tx: Tx, row: AuditRow): Promise<AnswerAudit> {
  const { scope, noScope, limits } = await scopeOf(tx, row);
  const stored = parseSentences(row.sentences);
  const sentences = (stored?.items ?? []).filter((s) => s.v).map((s) => auditSentence(s.t, scope));
  return {
    ref: row.ref,
    thread: row.threadKind,
    questionKind: row.questionKind,
    question: row.question,
    ply: row.ply,
    model: row.model,
    promptVersion: row.promptVersion,
    toolRounds: row.toolRounds ?? 0,
    regenerated: row.regenerated,
    createdAt: row.createdAt.toISOString(),
    noScope,
    limits,
    sentences,
  };
}

export type AuditOptions = { refs?: readonly string[]; sample?: number; days?: number; seed?: number };

/** The whole audit inside one READ ONLY transaction (any write in it fails in Postgres). */
export async function runAudit(db: PrismaClient, opts: AuditOptions): Promise<AnswerAudit[]> {
  const n = opts.sample ?? DEFAULT_SAMPLE;
  const days = opts.days ?? DEFAULT_DAYS;
  if (!Number.isInteger(n) || n < 1 || n > MAX_SAMPLE) throw new SampleAuditUsageError(`--sample must be 1…${MAX_SAMPLE}`);
  if (!Number.isInteger(days) || days < 1 || days > 400) throw new SampleAuditUsageError("--days must be 1…400");
  if (opts.seed !== undefined && !(opts.seed >= -1 && opts.seed <= 1)) throw new SampleAuditUsageError("--seed must be in [-1, 1]");
  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      if (opts.seed !== undefined) await tx.$executeRaw`SELECT setseed(${opts.seed}::float8)`;
      const rows = await tx.$queryRaw<AuditRow[]>(opts.refs?.length ? refsSql(opts.refs) : sampleSql(n, days));
      const out: AnswerAudit[] = [];
      for (const row of rows) out.push(await auditRow(tx, row));
      return out;
    },
    { timeout: 300_000, maxWait: 30_000 },
  );
}

export function needsALook(a: AnswerAudit): boolean {
  return a.noScope !== null || a.sentences.some((s) => !s.ok);
}

/** The printed report (stdout only). Message refs, never member names. */
export function report(audits: readonly AnswerAudit[], host: string): string {
  const lines: string[] = [`coach sample audit · ${audits.length} answer(s) · database host ${host}`, ""];
  let sentences = 0;
  let failed = 0;
  let unchecked = 0;
  audits.forEach((a, i) => {
    lines.push(`[${i + 1}/${audits.length}] ${a.ref} · ${a.thread.toLowerCase()} · ${a.questionKind?.toLowerCase() ?? "?"}${a.ply !== null ? ` ply ${a.ply}` : ""} · model ${a.model ?? "?"} · prompt v${a.promptVersion ?? "?"} · ${a.createdAt.slice(0, 10)}${a.regenerated ? " · regenerated" : ""}`);
    lines.push(`  Q: ${(a.question ?? "").replace(/\s+/g, " ").slice(0, 300)}`);
    if (a.noScope) lines.push(`  ! facts not rebuilt: ${a.noScope}`);
    for (const l of a.limits) lines.push(`  ~ limit: ${l}`);
    for (const s of a.sentences) {
      sentences += 1;
      if (!s.ok) failed += 1;
      unchecked += s.unchecked.length;
      lines.push(`  ${s.ok ? "ok  " : "LOOK"} ${s.text}`);
      if (!s.ok) for (const r of s.reasons) lines.push(`         ${r}`);
      lines.push(`       claims: ${s.claims.length ? s.claims.join(" · ") : "none the verifier reads"}`);
      for (const u of s.unchecked) lines.push(`       for a human: "${u}"`);
    }
    lines.push("");
  });
  lines.push(`sentences ${sentences} · re-verified ${sentences - failed} · need a look ${failed} · clauses for a human ${unchecked}`);
  return lines.join("\n");
}

function hostOf(url: string): string {
  try {
    return new URL(url).host || "?";
  } catch {
    return "?";
  }
}

export async function main(argv: readonly string[], env: Readonly<Record<string, string | undefined>> = process.env): Promise<number> {
  let values: { sample?: string; days?: string; refs?: string; seed?: string };
  try {
    values = parseArgs({ args: [...argv], options: { sample: { type: "string" }, days: { type: "string" }, refs: { type: "string" }, seed: { type: "string" } }, strict: true }).values;
  } catch (err) {
    console.error(`sample-audit: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }
  const url = env.DATABASE_URL?.trim();
  if (!url) {
    console.error("sample-audit: set DATABASE_URL (a read-only connection)");
    return 2;
  }
  const db = createPrismaClient({ datasourceUrl: url });
  try {
    const refs = values.refs?.split(",").map((s) => s.trim()).filter(Boolean);
    const audits = await runAudit(db, {
      ...(refs?.length ? { refs } : {}),
      ...(values.sample ? { sample: Number(values.sample) } : {}),
      ...(values.days ? { days: Number(values.days) } : {}),
      ...(values.seed ? { seed: Number(values.seed) } : {}),
    });
    console.log(report(audits, hostOf(url)));
    return audits.some(needsALook) ? 1 : 0;
  } catch (err) {
    if (err instanceof SampleAuditUsageError) {
      console.error(`sample-audit: ${err.message}`);
      return 2;
    }
    throw err;
  } finally {
    await db.$disconnect();
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(err instanceof Error ? `${err.name}: ${err.message}` : err);
      process.exit(1);
    },
  );
}
