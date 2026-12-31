/**
 * J7 · lessons/build (phase-08 plan 6.4 J7, 8.6). Builds `lessons` + `lesson_steps` from
 * `content/lessons/<slug>.json` (authored: metadata, narration per ply, checkpoints, intro/story/outro) and
 * `content/lessons/sources/<slug>.pgn` (the verified game score, with a [Source] header).
 *
 * Checks (plan 8.6; any failure aborts that lesson, prints `lesson.build_failed <slug>` and sets exit code 1):
 *   1. the score replays legally; its headers match the lesson (Event, year of Date, White, Black) and carry [Source];
 *   2. 0 ≤ startPly < endPly ≤ the score's plies; legendColor ∈ {w, b};
 *   3. every step (ply in (startPly, endPly]) gets san / uci / fenAfter computed from the score, never authored;
 *   4. every checkpoint ply is a move by legendColor, inside the lesson, with a prompt, a hint and a correctText, and a
 *      badge ∈ {best, brilliant, great_find}; narration is never authored on a ply outside the lesson;
 *   5. every alsoAccept UCI is legal at the checkpoint; with --engine (the pinned Stockfish 18 build, 1M nodes) it is
 *      within 2 Win% of the legend's move (P3's Win% formula, @repo/chess-analysis/winpct);
 *   6. narration ≤ 600 chars per ply, prompts ≤ 300, hints ≤ 300, correctText ≤ 400; every SAN-like token in the prose
 *      (piece moves, pawn captures, castling, numbered moves; bare squares such as "d7" are squares, not moves) is a
 *      legal move in the position before or after its ply (intro: around startPly; outro: around endPly);
 *   7. every opening name the lesson lists in `mentions` is an `openings.name` (R-CO-03; needs the database);
 *   8. durationSec, when not authored, = round((plies × 8 + checkpoints × 45) / 60) × 60;
 *   + every authored theme is confirmed by @repo/chess-analysis tagThemes() on at least one checkpoint position.
 * Writes (`--apply`): upsert `lessons` by slug and replace its `lesson_steps` in ONE transaction, only when a column or
 * a step differs; contentVersion + 1 on a change. `--reviewed-by=<name>` (the chess-accuracy sign-off) sets verifiedAt;
 * a changed lesson without it loses verifiedAt and is unpublished. `--publish` sets isPublished only with verifiedAt
 * and only when `--health-url` reports `features.learnPlayer: true` (the deployed web has the P8b player). A loopback
 * database (CI's service container, a stage-A Docker Postgres) has no deployed web to ask, so there `--publish` needs no
 * `--health-url` (publishGate); every other host still does.
 *
 *   DATABASE_URL=<local> npx tsx scripts/lessons/build.ts [--apply] [--engine] [--reviewed-by=<name>] [--publish
 *     --health-url=http://localhost:3805/api/health] [--only=<slug>] [--revalidate-url=http://localhost:3805]
 */
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Chess, type Move } from "chess.js";
import { Prisma, type PrismaClient } from "@repo/db";
import { tagThemes } from "@repo/chess-analysis/themes/index";
import { winPct } from "@repo/chess-analysis/winpct";
import { z } from "zod";
import { assertP8Host, isEntryPoint, LOOPBACK_HOSTS, openP8Db, p8DatabaseUrl, parseP8Args, recordP8Backfill, reportFailure, revalidateTags, SeedGuardError } from "../backfill/p08-common";

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const LESSONS_DIR = path.join(WEB_DIR, "content/lessons");
export const STOCKFISH_PATH = "/Users/rohitpandit/.config/replay-chess/build/phase3/stockfish/bin/stockfish";
export const ENGINE_NODES = 1_000_000;
export const ALSO_ACCEPT_WIN_PCT = 2;
export const BADGES = ["best", "brilliant", "great_find"] as const;

const Uci = z.string().regex(/^[a-h][1-8][a-h][1-8][qrbn]?$/);
export const LessonCheckpointFile = z.strictObject({
  ply: z.number().int().min(1),
  prompt: z.string().min(1).max(300),
  hint: z.string().min(1).max(300),
  correctText: z.string().min(1).max(400),
  badge: z.enum(BADGES),
  alsoAccept: z.array(Uci).max(8).optional(),
});
export const LessonFile = z.strictObject({
  slug: z.string().regex(/^[a-z0-9-]{1,80}$/),
  source: z.string().min(3).max(400),
  legend: z.string().regex(/^[a-z0-9-]{1,80}$/),
  legendOrder: z.number().int().min(1).max(99),
  pathOrder: z.number().int().min(1).max(99).nullable(),
  title: z.string().min(1).max(80),
  idea: z.string().min(1).max(120),
  themes: z.array(z.string().regex(/^(rc:)?[A-Za-z0-9]{2,30}$/)).max(12),
  event: z.string().min(1).max(80),
  year: z.number().int().min(1400).max(2100),
  whiteName: z.string().min(1).max(40),
  blackName: z.string().min(1).max(40),
  legendColor: z.enum(["w", "b"]),
  startPly: z.number().int().min(0),
  endPly: z.number().int().min(1),
  playItOut: z.strictObject({ position: z.string().regex(/^[a-z0-9-]{1,80}$/), ply: z.number().int().min(0) }).nullable(),
  mentions: z.array(z.string().min(2).max(120)).max(20),
  intro: z.string().min(1).max(1200),
  story: z.string().min(1).max(2000),
  outro: z.string().min(1).max(1200),
  durationSec: z.number().int().min(60).max(3600).optional(),
  audioUrl: z.url().max(300).optional(),
  narration: z.record(z.string().regex(/^\d{1,3}$/), z.string().min(1)),
  checkpoints: z.array(LessonCheckpointFile).min(1).max(12),
});
export type LessonFile = z.infer<typeof LessonFile>;

export interface StepRow {
  ply: number;
  san: string;
  uci: string;
  fenAfter: string;
  narration: string | null;
  checkpoint: boolean;
  prompt: string | null;
  hint: string | null;
  correctText: string | null;
  badge: string | null;
  alsoAccept: string | null;
}

export interface LessonColumns {
  slug: string;
  legendOrder: number;
  pathOrder: number | null;
  title: string;
  idea: string;
  themes: string[];
  event: string;
  year: number;
  whiteName: string;
  blackName: string;
  legendColor: string;
  pgn: string;
  startPly: number;
  endPly: number;
  playItOutPly: number | null;
  intro: string;
  story: string;
  outro: string;
  audioUrl: string | null;
  durationSec: number;
}

export interface BuiltLesson {
  slug: string;
  issues: string[];
  columns: LessonColumns | null;
  steps: StepRow[];
  /** Per checkpoint: the position before it, the legend's move and the alsoAccept moves (the engine check's input). */
  engineChecks: { ply: number; fen: string; legendUci: string; alsoAccept: string[] }[];
  /** Theme keys tagThemes() returns on the checkpoint positions. */
  confirmedThemes: string[];
  /** Plan 6.4 J7 references resolved by the writer. */
  refs: { legendSlug: string; positionSlug: string | null };
}

const uciOf = (m: Move) => m.from + m.to + (m.promotion ?? "");

/** SAN-like tokens a reader would take for a move (bare squares are excluded on purpose). */
export function sanTokens(text: string): string[] {
  const out: string[] = [];
  const re = /(?:^|[\s(“"'])(?:\d+\s*(?:\.{1,3}|…)\s*)?(O-O-O|O-O|[KQRBN][a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?|[a-h]x[a-h][1-8](?:=[QRBN])?[+#]?)(?=[\s,.;:!?)”"']|$)/g;
  for (const m of text.matchAll(re)) out.push(m[1]!);
  // Numbered pawn moves ("1.e4", "5…exd4", "6.cxd4") are moves even though a bare "e4" is a square.
  const numbered = /\d+\s*(?:\.{1,3}|…)\s*([a-h][1-8](?:=[QRBN])?[+#]?)(?=[\s,.;:!?)]|$)/g;
  for (const m of text.matchAll(numbered)) out.push(m[1]!);
  return out;
}

/** Is `san` legal in `fen`? (check/mate suffixes are compared loosely). */
export function sanLegal(fen: string, san: string): boolean {
  const bare = san.replace(/[+#]$/, "");
  return new Chess(fen).moves().some((m) => m.replace(/[+#]$/, "") === bare);
}

// ── counting claims (fix-r6) ──────────────────────────────────────────────────────────────────────────────────────
// Staging 6065f6db m9: the Opera lesson said "Black has guarded d7 twice" where d7 is defended four times (Ke8, Qe7,
// Nf6, Rd8). Prose that counts the guards or attackers of a square is checked against the position it describes:
//   "<side?> … guards / defends / attacks / protects <sq> once | twice | three times | N times"
//   "<sq> is guarded / defended / attacked once | twice | … "
//   "… guards <sq> a second | third | fourth time" (the count after it)
//   "only one (<colour>) piece guards <sq>" / "only the <piece> guards <sq>" (one guard, of that kind)
// The side counted is the one named in the sentence (White / Black); else the defender of the piece on the square for
// guard words and its opponent for attack words. A claim the position contradicts is an issue (the build stops).
const COUNT_WORDS: Record<string, number> = { once: 1, twice: 2, "three times": 3, "four times": 4, "five times": 5, "six times": 6 };
const ORDINALS: Record<string, number> = { second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6 };
const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 };
const PIECE_WORDS: Record<string, string> = { king: "k", queen: "q", rook: "r", bishop: "b", knight: "n", pawn: "p" };
const GUARD = "guard|guards|guarded|defend|defends|defended|protect|protects|protected";
const ATTACK = "attack|attacks|attacked";

/** The pieces of `color` that attack `square` in `fen` (pins ignored, as a reader counts). */
function attackersOf(fen: string, square: string, color: "w" | "b"): { type: string; square: string }[] {
  const chess = new Chess(fen);
  return chess.attackers(square as Parameters<Chess["attackers"]>[0], color).map((sq) => ({ type: chess.get(sq)!.type, square: sq }));
}

/** Every counting claim of `text` the position `fen` contradicts ("" when none). */
export function countClaimIssues(text: string, fen: string): string[] {
  const issues: string[] = [];
  const chess = new Chess(fen);
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    const named = /\bwhite\b/i.test(sentence) ? "w" : /\bblack\b/i.test(sentence) ? "b" : null;
    /** The side(s) the claim may be about: the named one, else the square's defender / attacker, else either. */
    const sidesFor = (sq: string, guard: boolean): ("w" | "b")[] => {
      if (named) return [named];
      const on = chess.get(sq as Parameters<Chess["get"]>[0]);
      if (!on) return ["w", "b"];
      return [guard ? on.color : on.color === "w" ? "b" : "w"];
    };
    const check = (verb: string, sq: string, want: number, piece: string | null, phrase: string, on: string | null = null) => {
      const guard = new RegExp(`^(${GUARD})$`, "i").test(verb);
      const found = sidesFor(sq, guard).map((side) => ({ side, got: attackersOf(fen, sq, side) }));
      if (found.some(({ got }) => got.length === want && (!piece || (got[0]!.type === piece && (!on || got[0]!.square === on))))) return;
      const seen = found
        .map(({ side, got }) => `${side === "w" ? "White" : "Black"} ${guard ? "guards" : "attacks"} ${sq} ${got.length} time(s) (${got.map((g) => g.type.toUpperCase() + g.square).join(", ") || "none"})`)
        .join("; ");
      issues.push(`"${phrase}": ${seen}${piece ? `, and the claim names one ${Object.keys(PIECE_WORDS).find((k) => PIECE_WORDS[k] === piece)}` : ""}`);
    };
    const counted = new RegExp(`\\b(${GUARD}|${ATTACK})\\s+([a-h][1-8])\\s+(once|twice|three times|four times|five times|six times|(\\d+) times)\\b`, "gi");
    for (const m of sentence.matchAll(counted)) check(m[1]!, m[2]!.toLowerCase(), m[4] ? Number(m[4]) : COUNT_WORDS[m[3]!.toLowerCase()]!, null, m[0]);
    const passive = new RegExp(`\\b([a-h][1-8])\\s+is\\s+(?:now\\s+)?(${GUARD}|${ATTACK})\\s+(once|twice|three times|four times|five times|six times|(\\d+) times)\\b`, "gi");
    for (const m of sentence.matchAll(passive)) check(m[2]!, m[1]!.toLowerCase(), m[4] ? Number(m[4]) : COUNT_WORDS[m[3]!.toLowerCase()]!, null, m[0]);
    const ordinal = new RegExp(`\\b(${GUARD}|${ATTACK})\\s+([a-h][1-8])\\s+(?:for\\s+)?a\\s+(second|third|fourth|fifth|sixth)\\s+time\\b`, "gi");
    for (const m of sentence.matchAll(ordinal)) check(m[1]!, m[2]!.toLowerCase(), ORDINALS[m[3]!.toLowerCase()]!, null, m[0]);
    // fix-r7: "the second defender of d7", "a third attacker on d7".
    const nth = new RegExp(`\\b(second|third|fourth|fifth|sixth)\\s+(defender|guard|protector|attacker)\\s+(?:of|on)\\s+([a-h][1-8])\\b`, "gi");
    for (const m of sentence.matchAll(nth)) check(/attacker/i.test(m[2]!) ? "attacks" : "guards", m[3]!.toLowerCase(), ORDINALS[m[1]!.toLowerCase()]!, null, m[0]);
    const onlyN = new RegExp(`\\bonly\\s+(one|two|three|four|five)\\s+(?:white\\s+|black\\s+)?pieces?\\s+(${GUARD}|${ATTACK})\\s+([a-h][1-8])\\b`, "gi");
    for (const m of sentence.matchAll(onlyN)) check(m[2]!, m[3]!.toLowerCase(), NUMBER_WORDS[m[1]!.toLowerCase()]!, null, m[0]);
    // "only the knight guards d8", fix-r7: "only the white knight on d7 guards d8", "only Black's king defends d8".
    const onlyThe = new RegExp(
      `\\bonly\\s+(?:the\\s+|(?:white|black)['’]s\\s+)?(?:white\\s+|black\\s+)?(king|queen|rook|bishop|knight|pawn)(?:\\s+on\\s+([a-h][1-8]))?\\s+(?:still\\s+|now\\s+)?(${GUARD}|${ATTACK})\\s+([a-h][1-8])\\b`,
      "gi",
    );
    for (const m of sentence.matchAll(onlyThe)) check(m[3]!, m[4]!.toLowerCase(), 1, PIECE_WORDS[m[1]!.toLowerCase()]!, m[0], m[2]?.toLowerCase() ?? null);
    // fix-r7: "d8 is guarded only by the king" (passive).
    const onlyBy = new RegExp(`\\b([a-h][1-8])\\s+is\\s+(?:now\\s+|still\\s+)?(${GUARD}|${ATTACK})\\s+only\\s+by\\s+(?:the\\s+)?(?:white\\s+|black\\s+)?(king|queen|rook|bishop|knight|pawn)(?:\\s+on\\s+([a-h][1-8]))?\\b`, "gi");
    for (const m of sentence.matchAll(onlyBy)) check(m[2]!, m[1]!.toLowerCase(), 1, PIECE_WORDS[m[3]!.toLowerCase()]!, m[0], m[4]?.toLowerCase() ?? null);
    // fix-r7 (the Opera correctText "d8 is no longer guarded" while Black's king still guarded it): zero guards.
    const none = new RegExp(`\\b([a-h][1-8])\\s+is\\s+(?:no\\s+longer|not|now\\s+not|left)\\s+(?:${GUARD}|un(?:guarded|defended|protected))\\b|\\b(?:nothing|no\\s+piece|nobody)\\s+(?:${GUARD})\\s+([a-h][1-8])\\b|\\b([a-h][1-8])\\s+is\\s+(?:now\\s+)?(?:unguarded|undefended|unprotected)\\b`, "gi");
    for (const m of sentence.matchAll(none)) check("guards", (m[1] ?? m[2] ?? m[3])!.toLowerCase(), 0, null, m[0]);
  }
  return issues;
}

// ── forcing and pin claims (fix-r7) ─────────────────────────────────────────────────────────────────────────────
// Staging run 9: "Bishop takes with check, and the knight has to recapture." passed the build while Ke7, Kd8 and Qxd7
// were also legal. A sentence that says a move is forced ("forced", "has to", "have to", "must", "no choice", "the only
// move") is true only when one of the positions it can describe (the one before the ply's move: the move itself was
// forced; the one after it: the reply is forced) has exactly ONE legal move. The engine sense ("every other move loses
// at once") is deliberately not accepted: prose that means it says so ("the only good move"), which this check ignores.
const FORCING = /\b(forced|has to|have to|had to|must|no choice|only (?:legal )?move|only reply)\b/i;
const IGNORE_FORCING = /\bonly good move\b/i;

/** Every forcing claim of `text` that none of `fens` bears out (exactly one legal move). */
export function forcedClaimIssues(text: string, fens: readonly string[]): string[] {
  const issues: string[] = [];
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    const m = FORCING.exec(sentence);
    if (!m || IGNORE_FORCING.test(sentence)) continue;
    const counts = fens.map((fen) => new Chess(fen).moves().length);
    if (counts.some((n) => n === 1)) continue;
    issues.push(`"${sentence.trim()}" says "${m[1]}", but the side to move has ${counts.join(" / ")} legal moves (${fens
      .map((fen) => new Chess(fen).moves().slice(0, 6).join(" "))
      .join(" / ")})`);
  }
  return issues;
}

/** The squares of the pieces (kings aside) pinned to their own king in `fen` (absolute pins). */
export function pinnedSquares(fen: string): string[] {
  const board = new Chess(fen);
  const out: string[] = [];
  for (const row of board.board()) {
    for (const p of row) {
      if (!p || p.type === "k") continue;
      const king = board.findPiece({ type: "k", color: p.color })[0];
      if (!king) continue;
      const enemy = p.color === "w" ? "b" : "w";
      const without = new Chess(fen, { skipValidation: true });
      without.remove(p.square);
      if (without.isAttacked(king, enemy) && !board.isAttacked(king, enemy)) out.push(p.square);
    }
  }
  return out;
}

/**
 * Every pin claim of `text` the position contradicts: "<the|a|the white|the black> <piece>[ on <sq>] … is pinned",
 * "the piece on <sq> is pinned", and "It is pinned" (the piece the ply's move put on `movedTo`).
 */
export function pinClaimIssues(text: string, fen: string, movedTo: string | null): string[] {
  const issues: string[] = [];
  const board = new Chess(fen);
  const pinned = pinnedSquares(fen);
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    if (!/\bpinned\b/i.test(sentence) || /\b(?:will|would|could|can|may)\s+(?:be\s+)?pin/i.test(sentence)) continue;
    const named = /\b(?:(white|black)\s+)?(king|queen|rook|bishop|knight|pawn|piece)(?:\s+(?:on|there\s+on)\s+([a-h][1-8]))?\b[^.!?]*?\b(?:is|stays|remains)\s+(?:now\s+|still\s+|also\s+)?pinned\b/i.exec(sentence);
    const it = /^\s*(?:it|that\s+piece)\s+is\s+(?:now\s+)?pinned\b/i.test(sentence) || /\.\s*It\s+is\s+pinned\b/.test(sentence);
    let candidates: string[];
    let what: string;
    if (named) {
      const color = named[1]?.toLowerCase()[0] as "w" | "b" | undefined;
      const type = PIECE_WORDS[named[2]!.toLowerCase()] ?? null;
      const on = named[3]?.toLowerCase() ?? null;
      candidates = pinned.filter((sq) => {
        const p = board.get(sq as Parameters<Chess["get"]>[0]);
        return p && (!color || p.color === color) && (!type || p.type === type) && (!on || sq === on);
      });
      what = named[0];
    } else if (it && movedTo) {
      candidates = pinned.filter((sq) => sq === movedTo);
      what = `the piece on ${movedTo}`;
    } else continue;
    if (candidates.length === 0) issues.push(`"${what}": no such piece is pinned (pinned: ${pinned.join(", ") || "none"})`);
  }
  return issues;
}

/** Plan 8.6 step 8. */
export function defaultDurationSec(plies: number, checkpoints: number): number {
  return Math.round((plies * 8 + checkpoints * 45) / 60) * 60;
}

function headerYear(date: string | undefined): number | null {
  const m = /^(\d{4})/.exec(date ?? "");
  return m ? Number(m[1]) : null;
}

/** Pure: every offline check of plan 8.6 and the computed rows. `knownOpeningNames` enables check 7. */
export function buildLesson(raw: unknown, pgn: string | null, opts: { knownOpeningNames?: ReadonlySet<string> } = {}): BuiltLesson {
  const parsed = LessonFile.safeParse(raw);
  const slug = (raw as { slug?: string })?.slug ?? "(unknown)";
  const empty: BuiltLesson = { slug, issues: [], columns: null, steps: [], engineChecks: [], confirmedThemes: [], refs: { legendSlug: "", positionSlug: null } };
  if (!parsed.success) return { ...empty, issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  const f = parsed.data;
  const issues: string[] = [];
  const out: BuiltLesson = { ...empty, slug: f.slug, refs: { legendSlug: f.legend, positionSlug: f.playItOut?.position ?? null } };
  if (!pgn) return { ...out, issues: [`no score at content/lessons/sources/${f.slug}.pgn`] };

  // 1.
  const game = new Chess();
  try {
    game.loadPgn(pgn);
  } catch (err) {
    return { ...out, issues: [`the score does not replay: ${(err as Error).message}`] };
  }
  const h = game.getHeaders();
  if (h.FEN) issues.push("the score must start from the standard position (no [SetUp]/[FEN])");
  if (!h.Source || !h.Source.trim()) issues.push("the score has no [Source] header");
  if (h.Event !== f.event) issues.push(`[Event "${h.Event ?? ""}"] ≠ event "${f.event}"`);
  if (headerYear(h.Date) !== f.year) issues.push(`[Date "${h.Date ?? ""}"] year ≠ ${f.year}`);
  if (h.White !== f.whiteName) issues.push(`[White "${h.White ?? ""}"] ≠ whiteName "${f.whiteName}"`);
  if (h.Black !== f.blackName) issues.push(`[Black "${h.Black ?? ""}"] ≠ blackName "${f.blackName}"`);
  const moves = game.history({ verbose: true });
  const fenAt = (ply: number) => (ply === 0 ? new Chess().fen() : moves[ply - 1]!.after);

  // 2.
  if (!(f.startPly >= 0 && f.startPly < f.endPly && f.endPly <= moves.length)) {
    issues.push(`0 ≤ startPly (${f.startPly}) < endPly (${f.endPly}) ≤ plies (${moves.length}) does not hold`);
    return { ...out, issues };
  }
  if (f.playItOut && f.playItOut.ply > f.endPly) issues.push(`playItOut.ply ${f.playItOut.ply} is after the lesson`);

  // 4.
  const cps = new Map(f.checkpoints.map((c) => [c.ply, c]));
  if (cps.size !== f.checkpoints.length) issues.push("two checkpoints on the same ply");
  for (const c of f.checkpoints) {
    if (c.ply <= f.startPly || c.ply > f.endPly) issues.push(`checkpoint ply ${c.ply} is outside (${f.startPly}, ${f.endPly}]`);
    else if (moves[c.ply - 1]!.color !== f.legendColor) issues.push(`checkpoint ply ${c.ply} is not a move by ${f.legendColor}`);
  }
  for (const k of Object.keys(f.narration)) {
    const ply = Number(k);
    if (ply <= f.startPly || ply > f.endPly) issues.push(`narration on ply ${ply} is outside (${f.startPly}, ${f.endPly}]`);
  }

  // 3 + 6 (lengths and SAN tokens per ply).
  const proseCheck = (label: string, text: string, plyBefore: number, plyAfter: number, claimsAt: number | readonly number[] | null = null) => {
    const inGame = (p: number) => p >= 0 && p <= moves.length;
    for (const tok of sanTokens(text)) {
      const ok = [plyBefore, plyAfter].some((p) => inGame(p) && sanLegal(fenAt(p), tok));
      if (!ok) issues.push(`${label}: "${tok}" is not a legal move around ply ${plyAfter}`);
    }
    // fix-r6: counting claims ("guarded d7 twice") against the position the text describes. fix-r7: a text that can
    // describe either side of its move (a correctText) passes when one of those positions bears every claim out; and
    // the pin claims ("It is pinned") in the same position(s).
    const at = (claimsAt === null ? [] : typeof claimsAt === "number" ? [claimsAt] : [...claimsAt]).filter(inGame);
    if (at.length > 0) {
      const per = at.map((p) => [
        ...countClaimIssues(text, fenAt(p)),
        ...pinClaimIssues(text, fenAt(p), p > 0 && p === plyAfter ? moves[p - 1]!.to : null),
      ]);
      const best = per.reduce((a, b) => (b.length < a.length ? b : a));
      for (const issue of best) issues.push(`${label}: ${issue}`);
    }
    // fix-r7: "forced" / "has to" / "must": exactly one legal move before or after the ply's move.
    const window = [plyBefore, plyAfter].filter(inGame).map(fenAt);
    for (const issue of forcedClaimIssues(text, window)) issues.push(`${label}: ${issue}`);
  };
  const steps: StepRow[] = [];
  for (let ply = f.startPly + 1; ply <= f.endPly; ply++) {
    const m = moves[ply - 1]!;
    const narration = f.narration[String(ply)] ?? null;
    const cp = cps.get(ply) ?? null;
    if (narration && narration.length > 600) issues.push(`narration of ply ${ply} is over 600 characters`);
    // Narration follows its ply (the position after it); a checkpoint's prompt and hint ask about the position before.
    if (narration) proseCheck(`narration ${ply}`, narration, ply - 1, ply, ply);
    if (cp) {
      proseCheck(`prompt ${ply}`, cp.prompt, ply - 1, ply, ply - 1);
      proseCheck(`hint ${ply}`, cp.hint, ply - 1, ply, ply - 1);
      proseCheck(`correctText ${ply}`, cp.correctText, ply - 1, ply, [ply - 1, ply]);
      for (const u of cp.alsoAccept ?? []) {
        const legal = new Chess(fenAt(ply - 1)).moves({ verbose: true }).some((x) => uciOf(x) === u);
        if (!legal) issues.push(`alsoAccept ${u} is not legal at ply ${ply}`);
        if (u === uciOf(m)) issues.push(`alsoAccept ${u} is the legend's own move at ply ${ply}`);
      }
      out.engineChecks.push({ ply, fen: fenAt(ply - 1), legendUci: uciOf(m), alsoAccept: cp.alsoAccept ?? [] });
    }
    steps.push({
      ply, san: m.san, uci: uciOf(m), fenAfter: m.after, narration, checkpoint: !!cp,
      prompt: cp?.prompt ?? null, hint: cp?.hint ?? null, correctText: cp?.correctText ?? null, badge: cp?.badge ?? null,
      alsoAccept: cp?.alsoAccept?.length ? cp.alsoAccept.join(" ") : null,
    });
  }
  proseCheck("intro", f.intro, f.startPly - 1, f.startPly, f.startPly);
  proseCheck("story", f.story, f.startPly - 1, f.startPly, f.startPly);
  proseCheck("outro", f.outro, f.endPly - 1, f.endPly, f.endPly);

  // 7.
  if (f.mentions.length && opts.knownOpeningNames) {
    for (const name of f.mentions) if (!opts.knownOpeningNames.has(name)) issues.push(`"${name}" is not an openings.name`);
  }
  for (const name of f.mentions) {
    const prose = [f.intro, f.story, f.outro, ...Object.values(f.narration)].join(" ");
    if (!prose.includes(name.split(":").at(-1)!.trim())) issues.push(`"${name}" is listed in mentions but not named in the prose`);
  }

  // Themes: confirmed by tagThemes on a checkpoint position (the line from the checkpoint to the lesson's end).
  const confirmed = new Set<string>();
  const finalMate = moves[f.endPly - 1]!.san.endsWith("#");
  for (const c of f.checkpoints) {
    if (c.ply <= f.startPly || c.ply > f.endPly) continue;
    const line = moves.slice(c.ply - 1, f.endPly).map(uciOf);
    const tagged = tagThemes({
      fen: fenAt(c.ply - 1),
      line,
      setupUci: c.ply >= 2 ? uciOf(moves[c.ply - 2]!) : null,
      mateIn: finalMate ? Math.ceil(line.length / 2) : null,
      cp: null,
    });
    for (const t of tagged.themes) confirmed.add(t);
  }
  out.confirmedThemes = [...confirmed].sort();
  for (const t of f.themes) if (!confirmed.has(t)) issues.push(`theme "${t}" is not confirmed by tagThemes() on any checkpoint`);

  const columns: LessonColumns = {
    slug: f.slug, legendOrder: f.legendOrder, pathOrder: f.pathOrder, title: f.title, idea: f.idea, themes: f.themes,
    event: f.event, year: f.year, whiteName: f.whiteName, blackName: f.blackName, legendColor: f.legendColor, pgn,
    startPly: f.startPly, endPly: f.endPly, playItOutPly: f.playItOut?.ply ?? null, intro: f.intro, story: f.story, outro: f.outro,
    audioUrl: f.audioUrl ?? null, durationSec: f.durationSec ?? defaultDurationSec(f.endPly - f.startPly, f.checkpoints.length),
  };
  return { ...out, issues, columns, steps };
}

// ── engine (check 5) ──────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Encoded eval (cp, or ±(30000 − n) for a mate in n) from the side to move's view, for each root move given
 * (`searchmoves`), plus the engine's own choice under the key "best" (a search over every move).
 */
export async function engineEvals(fen: string, ucis: readonly string[], opts: { path?: string; nodes?: number } = {}): Promise<Map<string, number> & { bestUci?: string }> {
  const bin = opts.path ?? STOCKFISH_PATH;
  if (!existsSync(bin)) throw new SeedGuardError(`--engine: no Stockfish at ${bin}`);
  const proc = spawn(bin, [], { stdio: ["pipe", "pipe", "ignore"] });
  let buf = "";
  const waiters: { test: (l: string) => boolean; resolve: (l: string) => void }[] = [];
  const lines: string[] = [];
  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (chunk: string) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      lines.push(line);
      const w = waiters.findIndex((x) => x.test(line));
      if (w >= 0) waiters.splice(w, 1)[0]!.resolve(line);
    }
  });
  const send = (cmd: string) => proc.stdin.write(`${cmd}\n`);
  const until = (test: (l: string) => boolean) => new Promise<string>((resolve) => waiters.push({ test, resolve }));
  try {
    send("uci");
    await until((l) => l === "uciok");
    send("setoption name Threads value 1");
    send("isready");
    await until((l) => l === "readyok");
    const out = new Map<string, number>() as Map<string, number> & { bestUci?: string };
    for (const u of [...ucis, "best"]) {
      lines.length = 0;
      send("ucinewgame");
      send(`position fen ${fen}`);
      send(`go nodes ${opts.nodes ?? ENGINE_NODES}${u === "best" ? "" : ` searchmoves ${u}`}`);
      const bestLine = await until((l) => l.startsWith("bestmove"));
      const info = [...lines].reverse().find((l) => / score (cp|mate) /.test(l));
      const m = info ? / score (cp|mate) (-?\d+)/.exec(info) : null;
      if (!m) throw new Error(`no score for ${u}`);
      const v = Number(m[2]);
      out.set(u, m[1] === "cp" ? v : v === 0 ? -30000 : Math.sign(v) * (30000 - Math.abs(v)));
      if (u === "best") out.bestUci = bestLine.split(/\s+/)[1];
    }
    send("quit");
    return out;
  } finally {
    proc.kill();
  }
}

/** Check 5 with the engine: every alsoAccept move within 2 Win% of the legend's move. */
export async function engineIssues(built: BuiltLesson, opts: { path?: string; nodes?: number } = {}): Promise<{ issues: string[]; lines: string[] }> {
  const issues: string[] = [];
  const lines: string[] = [];
  for (const c of built.engineChecks) {
    const evals = await engineEvals(c.fen, [c.legendUci, ...c.alsoAccept], opts);
    const legend = winPct(evals.get(c.legendUci)!);
    lines.push(`ply ${c.ply}: legend ${c.legendUci} ${legend.toFixed(1)} Win%; engine best ${evals.bestUci} ${winPct(evals.get("best")!).toFixed(1)} Win%`);
    for (const u of c.alsoAccept) {
      const w = winPct(evals.get(u)!);
      lines.push(`ply ${c.ply}: ${u} ${w.toFixed(1)} Win% vs ${c.legendUci} ${legend.toFixed(1)}`);
      if (legend - w > ALSO_ACCEPT_WIN_PCT) issues.push(`alsoAccept ${u} at ply ${c.ply} is ${(legend - w).toFixed(1)} Win% worse than the legend's move`);
    }
  }
  return { issues, lines };
}

// ── writer ────────────────────────────────────────────────────────────────────────────────────────────────────────

export function readLessonFiles(dir: string = LESSONS_DIR): { file: string; raw: unknown; pgn: string | null }[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => {
      const slug = f.replace(/\.json$/, "");
      const pgnFile = path.join(dir, "sources", `${slug}.pgn`);
      return { file: f, raw: JSON.parse(readFileSync(path.join(dir, f), "utf8")), pgn: existsSync(pgnFile) ? readFileSync(pgnFile, "utf8") : null };
    });
}

const COLUMN_KEYS = [
  "legendOrder", "pathOrder", "title", "idea", "themes", "event", "year", "whiteName", "blackName", "legendColor", "pgn", "startPly", "endPly",
  "playItOutPly", "intro", "story", "outro", "audioUrl", "durationSec",
] as const;
const STEP_KEYS = ["ply", "san", "uci", "fenAfter", "narration", "checkpoint", "prompt", "hint", "correctText", "badge", "alsoAccept"] as const;

/** Field-by-field diff of the computed lesson against the stored row and steps (plan 6.4 J7 predicate). */
export function lessonDiff(
  built: { columns: LessonColumns; steps: StepRow[]; legendId: bigint; chessPositionId: bigint | null },
  stored: (Record<string, unknown> & { legendId: bigint; chessPositionId: bigint | null }) | null,
  storedSteps: readonly Record<string, unknown>[],
): string[] {
  if (!stored) return ["(new lesson)"];
  const changed: string[] = [];
  for (const k of COLUMN_KEYS) if (JSON.stringify(built.columns[k]) !== JSON.stringify(stored[k])) changed.push(k);
  if (built.legendId !== stored.legendId) changed.push("legendId");
  if (built.chessPositionId !== stored.chessPositionId) changed.push("chessPositionId");
  const a = built.steps.map((s) => STEP_KEYS.map((k) => s[k]));
  const b = [...storedSteps].sort((x, y) => Number(x.ply) - Number(y.ply)).map((s) => STEP_KEYS.map((k) => s[k]));
  if (JSON.stringify(a) !== JSON.stringify(b)) changed.push("steps");
  return changed;
}

export async function healthHasPlayer(url: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return false;
    const body = (await res.json()) as { data?: { features?: { learnPlayer?: unknown } }; features?: { learnPlayer?: unknown } };
    return (body.data?.features?.learnPlayer ?? body.features?.learnPlayer) === true;
  } catch {
    return false;
  }
}

export interface WriteResult {
  slug: string;
  action: "insert" | "update" | "unchanged" | "failed";
  changed: string[];
  contentVersion: number | null;
  verified: boolean;
  published: boolean;
  issues: string[];
}

export async function writeLesson(
  db: PrismaClient,
  built: BuiltLesson,
  opts: { apply: boolean; reviewedBy?: string; publish?: boolean; now?: Date },
): Promise<WriteResult> {
  const fail = (issues: string[]): WriteResult => ({ slug: built.slug, action: "failed", changed: [], contentVersion: null, verified: false, published: false, issues });
  if (!built.columns || built.issues.length) return fail(built.issues);
  const legend = await db.legend.findUnique({ where: { slug: built.refs.legendSlug }, select: { id: true } });
  if (!legend) return fail([`no legend with slug ${built.refs.legendSlug} (run catalog-keys first)`]);
  const position = built.refs.positionSlug
    ? await db.chessPosition.findUnique({ where: { slug: built.refs.positionSlug }, select: { id: true } })
    : null;
  if (built.refs.positionSlug && !position) return fail([`no position with slug ${built.refs.positionSlug} (run legend-practice-seed first)`]);
  const stored = await db.lesson.findUnique({ where: { slug: built.slug } });
  const storedSteps = stored ? await db.lessonStep.findMany({ where: { lessonId: stored.id } }) : [];
  const changed = lessonDiff({ columns: built.columns, steps: built.steps, legendId: legend.id, chessPositionId: position?.id ?? null }, stored, storedSteps);
  const now = opts.now ?? new Date();
  const verifiedAt = opts.reviewedBy ? now : changed.length ? null : (stored?.verifiedAt ?? null);
  const publish = !!opts.publish && verifiedAt !== null;
  const isPublished = publish || (changed.length === 0 && !!stored?.isPublished && verifiedAt !== null);
  const verifyChanged = (verifiedAt === null) !== (stored?.verifiedAt == null) || !!opts.reviewedBy;
  const publishChanged = isPublished !== !!stored?.isPublished;
  const action: WriteResult["action"] = !stored ? "insert" : changed.length || verifyChanged || publishChanged ? "update" : "unchanged";
  const contentVersion = !stored ? 1 : changed.length ? stored.contentVersion + 1 : stored.contentVersion;
  const result: WriteResult = { slug: built.slug, action, changed, contentVersion, verified: verifiedAt !== null, published: isPublished, issues: [] };
  if (!opts.apply || action === "unchanged") return result;
  const cols: Omit<LessonColumns, "slug"> & { slug?: string } = { ...built.columns };
  delete cols.slug;
  // One transaction per lesson; a caller that already holds one (a transaction client has no $transaction) runs inside it.
  const inTx = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) =>
    typeof (db as { $transaction?: unknown }).$transaction === "function" ? db.$transaction(fn) : fn(db as unknown as Prisma.TransactionClient);
  await inTx(async (tx) => {
    const data = { ...cols, legendId: legend.id, chessPositionId: position?.id ?? null, contentVersion, verifiedAt, isPublished };
    const row = stored
      ? await tx.lesson.update({ where: { id: stored.id }, data, select: { id: true } })
      : await tx.lesson.create({ data: { slug: built.slug, ...data }, select: { id: true } });
    if (!stored || changed.includes("steps") || changed.includes("(new lesson)")) {
      await tx.lessonStep.deleteMany({ where: { lessonId: row.id } });
      await tx.lessonStep.createMany({ data: built.steps.map((s) => ({ lessonId: row.id, ...s })) });
    }
  });
  return result;
}

/**
 * How `--publish` is allowed: `"health"` = ask the deployed web (`--health-url` given); `"loopback"` = a throwaway local
 * database (CI, stage A) with no deployed web. A non-loopback host without `--health-url` is refused.
 */
export function publishGate(healthUrl: string | undefined, dbHost: string): "health" | "loopback" {
  if (healthUrl) return "health";
  if (LOOPBACK_HOSTS.includes(dbHost.toLowerCase())) return "loopback";
  throw new SeedGuardError("--publish needs --health-url=<deployed /api/health> (only a loopback database publishes without it)");
}

async function main() {
  const cli = parseP8Args(process.argv.slice(2), { flags: ["--engine", "--publish"], options: ["reviewed-by", "health-url", "only", "engine-path"] });
  const log = (l: string) => console.log(l);
  const reviewedBy = cli.options.get("reviewed-by");
  if (reviewedBy !== undefined && !/^[A-Za-z0-9 ._-]{2,60}$/.test(reviewedBy)) throw new SeedGuardError("--reviewed-by takes a name (letters, digits, space . _ -)");
  const publish = cli.flags.has("--publish");
  if (publish) {
    const health = cli.options.get("health-url");
    if (publishGate(health, assertP8Host(p8DatabaseUrl())) === "health" && !(await healthHasPlayer(health!))) {
      throw new SeedGuardError("--publish refused: /api/health does not report features.learnPlayer = true");
    }
  }
  const only = cli.options.get("only");
  const files = readLessonFiles().filter((f) => !only || f.file === `${only}.json`);
  const { db } = await openP8Db(log);
  try {
    log(cli.apply ? "mode     APPLY" : "mode     dry run (pass --apply to write)");
    const results: WriteResult[] = [];
    const tags: string[] = [];
    for (const f of files) {
      const mentions = (f.raw as { mentions?: string[] }).mentions ?? [];
      const known = new Set(
        mentions.length ? (await db.$queryRaw<{ name: string }[]>(Prisma.sql`SELECT DISTINCT name FROM openings WHERE name = ANY(${mentions}::text[])`)).map((r) => r.name) : [],
      );
      const built = buildLesson(f.raw, f.pgn, { knownOpeningNames: known });
      if (cli.flags.has("--engine") && built.issues.length === 0) {
        const e = await engineIssues(built, { path: cli.options.get("engine-path") });
        for (const l of e.lines) log(`engine   ${built.slug} ${l}`);
        if (built.engineChecks.every((c) => c.alsoAccept.length === 0)) log(`engine   ${built.slug}: no alsoAccept moves to check`);
        built.issues.push(...e.issues);
      }
      const r = await writeLesson(db, built, { apply: cli.apply, reviewedBy, publish });
      results.push(r);
      if (r.action === "failed") {
        log(`lesson.build_failed ${r.slug}`);
        for (const i of r.issues) log(`  ${i}`);
        process.exitCode = 1;
        continue;
      }
      log(`${r.action.padEnd(9)} ${r.slug} v${r.contentVersion}${r.changed.length ? ` [${r.changed.join(", ")}]` : ""}; themes confirmed ${built.confirmedThemes.join(" ")}; ${r.verified ? "verified" : "not verified"}; ${r.published ? "published" : "unpublished"}`);
      if (r.action !== "unchanged") tags.push(`lesson:${r.slug}`, "lessons", `legend:${built.refs.legendSlug}`);
    }
    const counts = {
      lessons: results.length,
      insert: results.filter((r) => r.action === "insert").length,
      update: results.filter((r) => r.action === "update").length,
      unchanged: results.filter((r) => r.action === "unchanged").length,
      failed: results.filter((r) => r.action === "failed").length,
    };
    log(`counts   ${JSON.stringify(counts)}`);
    if (cli.apply && counts.insert + counts.update > 0) {
      await recordP8Backfill(db, "lessons_build", { ...counts, reviewed: reviewedBy !== undefined, published: publish });
    }
    if (cli.apply) for (const line of await revalidateTags(cli.options.get("revalidate-url"), [...new Set(tags)])) log(line);
  } finally {
    await db.$disconnect();
  }
}

if (isEntryPoint(import.meta.url)) main().catch((err) => reportFailure("lessons/build", err));
