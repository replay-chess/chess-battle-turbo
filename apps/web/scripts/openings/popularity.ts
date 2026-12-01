/**
 * J8 (popularity part) · openings/popularity (phase-08 plan D8-19, 6.4 J8, 7.7): how many rated blitz/rapid games at
 * 1600–2200 reach each opening line's final position, counted offline from Lichess's CC0 game database. Three modes:
 *
 *   1. Count (`--stdin`): reads PGN from stdin (a monthly dump piped through zstd, or a sample), keeps games whose
 *      WhiteElo and BlackElo are both in 1600–2200 and whose TimeControl is blitz or rapid (base ≥ 180 s, Lichess's
 *      estimate base + 40 × increment < 1500 s), replays the first 24 plies with chess.js and counts, once per game,
 *      every position whose EPD is the final EPD of an opening line (the CC0 openings TSVs in public/openings, the
 *      same lines and the same replay as `openings.epd`). Writes `content/openings/popularity.<yyyy-mm>.json`
 *      (deterministic: no timestamps, keys sorted).
 *
 *        zstd -dc lichess_db_standard_rated_2026-10.pgn.zst | npx tsx scripts/openings/popularity.ts --stdin \
 *          --max-games 3000000 --kind=monthly-dump --source="lichess_db_standard_rated_2026-10.pgn.zst"
 *
 *   2. Convert (`--to-pgn=<file>`, repeatable): prints PGN for games kept as JSON on this machine, so they can be piped
 *      into mode 1: a `.jsonl` of `{items: [{headers, movetext}]}` cells (P6's baseline sample of the October 2026 dump)
 *      or a `{games: [{moves, clock, speed, status, winner}]}` pool (FX/import/source/cc0-pool.json). Only facts the
 *      source holds become headers: the pool has no ratings, so its games carry no Elo headers.
 *
 *   3. Apply (`--apply`, dry run by default): sets `openings.popularity` from a popularity file (`--file=…`, default the
 *      newest committed `content/openings/popularity.*.json`) for every row with an `epd`: the count of its EPD, else 0.
 *      Writes only rows whose value differs (`IS DISTINCT FROM`), so a second `--apply` changes 0 rows. Reports every
 *      active mainline left at 0 (with the reason) and every row without an `epd`; `--report=<path>` writes the full
 *      list as JSON. One audit row per applied run that changed rows; with `--revalidate-url` one INT-R call for
 *      `openings`, the touched `openings:<letter>` tags and `catalog-version`. `updatedAt` is left alone (a ranking
 *      statistic is not a content edit, so sitemap lastmod does not move every month).
 *
 *        DATABASE_URL=<local> npx tsx scripts/openings/popularity.ts --apply [--revalidate-url=http://localhost:3805]
 *
 * The database URL comes from the shell only and the host must be in BACKFILL_ALLOWED_HOSTS (default: loopback), as for
 * every P8 content script (../backfill/p08-common.ts). Nothing is downloaded: the dump is the operator's file.
 */
import { createReadStream, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { Chess } from "chess.js";
import { epdOf } from "@repo/chess-analysis/board";
import { replayOpening } from "@repo/chess-analysis/book";
import { Prisma, type PrismaClient } from "@repo/db";
import { z } from "zod";
import { audit } from "../../lib/audit";
import { BATCH_SIZE, SeedGuardError, isEntryPoint, n, openP8Db, reportFailure, revalidateTags } from "../backfill/p08-common";

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const OPENINGS_TSV_DIR = path.join(WEB_DIR, "public/openings");
export const POPULARITY_DIR = path.join(WEB_DIR, "content/openings");
export const POPULARITY_FILE_RE = /^popularity\.(\d{4}-\d{2})\.json$/;
export const AUDIT_ACTION = "backfill.openings_popularity";

// ── filters (plan 6.4 J8) ─────────────────────────────────────────────────────────────────────────────────────

export const FILTERS = Object.freeze({
  minElo: 1600,
  maxElo: 2200,
  /** Lichess speeds kept. */
  speeds: ["blitz", "rapid"] as const,
  minBaseSeconds: 180,
  /** Plies replayed per game. */
  plies: 24,
});

export type Speed = "ultraBullet" | "bullet" | "blitz" | "rapid" | "classical" | "correspondence";

/**
 * Lichess's speed of a PGN `TimeControl` ("300+3"): the estimated duration base + 40 × increment, with the bounds
 * Lichess uses (≤ 29 ultraBullet, ≤ 179 bullet, ≤ 479 blitz, ≤ 1499 rapid, else classical); "-" is correspondence.
 * Returns null when the header does not parse.
 */
export function timeControlOf(tc: string | undefined): { base: number; increment: number; speed: Speed } | null {
  if (tc === undefined) return null;
  const t = tc.trim();
  if (t === "-") return { base: 0, increment: 0, speed: "correspondence" };
  const m = /^(\d{1,6})\+(\d{1,4})$/.exec(t);
  if (!m) return null;
  const base = Number(m[1]);
  const increment = Number(m[2]);
  const est = base + 40 * increment;
  const speed: Speed = est <= 29 ? "ultraBullet" : est <= 179 ? "bullet" : est <= 479 ? "blitz" : est <= 1499 ? "rapid" : "classical";
  return { base, increment, speed };
}

export type RejectReason = "unrated" | "variant" | "setup" | "rating" | "speed" | "moves";
export const REJECT_REASONS: readonly RejectReason[] = ["unrated", "variant", "setup", "rating", "speed", "moves"];

const eloOf = (v: string | undefined): number | null => (v !== undefined && /^\d{3,4}$/.test(v.trim()) ? Number(v.trim()) : null);

/** Why a game's headers keep it out of the count, or null when it is counted. Pure. */
export function rejectByHeaders(headers: Readonly<Record<string, string>>): RejectReason | null {
  const event = headers.Event;
  if (event !== undefined && !/^rated\b/i.test(event.trim())) return "unrated";
  const variant = headers.Variant;
  if (variant !== undefined && !/^(standard|chess)$/i.test(variant.trim())) return "variant";
  if (headers.FEN !== undefined || headers.SetUp === "1") return "setup";
  const w = eloOf(headers.WhiteElo);
  const b = eloOf(headers.BlackElo);
  if (w === null || b === null || w < FILTERS.minElo || w > FILTERS.maxElo || b < FILTERS.minElo || b > FILTERS.maxElo) return "rating";
  const tc = timeControlOf(headers.TimeControl);
  if (!tc || tc.base < FILTERS.minBaseSeconds || !(FILTERS.speeds as readonly string[]).includes(tc.speed)) return "speed";
  return null;
}

// ── PGN reading ───────────────────────────────────────────────────────────────────────────────────────────────

export interface PgnGame {
  headers: Record<string, string>;
  movetext: string;
}

const HEADER_RE = /^\[([A-Za-z0-9_]+)\s+"((?:[^"\\]|\\.)*)"\s*\]\s*$/;

/** `[Key "Value"]` → [key, value] (PGN escapes `\"` and `\\` undone), or null. */
export function parseHeaderLine(line: string): [string, string] | null {
  const m = HEADER_RE.exec(line.trim());
  return m ? [m[1]!, m[2]!.replace(/\\(["\\])/g, "$1")] : null;
}

const RESULT_END_RE = /(^|\s)(1-0|0-1|1\/2-1\/2|\*)\s*$/;

/**
 * Splits a PGN line stream into games: header lines, then movetext lines; a header after movetext, or movetext after
 * a result token, starts the next game. `%` escape lines are skipped and `;` comments are cut at the end of their line (PGN standard 6, 5).
 */
export async function* readPgnGames(lines: AsyncIterable<string> | Iterable<string>): AsyncGenerator<PgnGame> {
  let headers: Record<string, string> = {};
  let headerCount = 0;
  let moves: string[] = [];
  let braces = 0;
  for await (const raw of lines) {
    const line = raw.replace(/\r$/, "");
    if (braces === 0 && line.startsWith("%")) continue;
    if (braces === 0 && line.startsWith("[")) {
      const h = parseHeaderLine(line);
      if (h) {
        if (moves.length > 0) {
          yield { headers, movetext: moves.join(" ") };
          headers = {};
          headerCount = 0;
          moves = [];
        }
        headers[h[0]] = h[1];
        headerCount++;
        continue;
      }
    }
    if (line.trim() === "") continue;
    if (braces === 0 && moves.length > 0 && RESULT_END_RE.test(moves.at(-1)!)) {
      // Movetext after a game's result token: the next game, even without headers.
      yield { headers, movetext: moves.join(" ") };
      headers = {};
      headerCount = 0;
      moves = [];
    }
    let text = line;
    if (braces === 0) {
      const semi = indexOutsideBraces(text, ";");
      if (semi >= 0) text = text.slice(0, semi);
    }
    for (const ch of text) {
      if (ch === "{") braces++;
      else if (ch === "}" && braces > 0) braces--;
    }
    moves.push(text);
  }
  if (moves.length > 0 || headerCount > 0) yield { headers, movetext: moves.join(" ") };
}

function indexOutsideBraces(s: string, needle: string): number {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "{") depth++;
    else if (c === "}" && depth > 0) depth--;
    else if (c === needle && depth === 0) return i;
  }
  return -1;
}

const RESULT_RE = /^(1-0|0-1|1\/2-1\/2|\*)$/;

/**
 * The first `max` SAN moves of a movetext: comments (`{…}`), variations (`(…)`, nested), NAGs (`$n`), move numbers,
 * results and `!`/`?` suffixes removed. Pure.
 */
export function movetextSans(movetext: string, max: number = Number.POSITIVE_INFINITY): string[] {
  const out: string[] = [];
  let depthParen = 0;
  let inBrace = false;
  let token = "";
  const flush = () => {
    if (token === "") return;
    const t = token;
    token = "";
    if (out.length >= max) return;
    const san = t.replace(/^\d+\.+/, "").replace(/[!?]+$/, "");
    if (san === "" || /^\$\d+$/.test(san) || RESULT_RE.test(san) || /^\d+\.*$/.test(san)) return;
    out.push(san);
  };
  for (const ch of movetext) {
    if (out.length >= max) break;
    if (inBrace) {
      if (ch === "}") inBrace = false;
      continue;
    }
    if (ch === "{") {
      flush();
      inBrace = true;
    } else if (ch === "(") {
      flush();
      depthParen++;
    } else if (ch === ")") {
      flush();
      if (depthParen > 0) depthParen--;
    } else if (depthParen > 0) {
      continue;
    } else if (ch === " " || ch === "\t" || ch === "\n") {
      flush();
    } else {
      token += ch;
    }
  }
  flush();
  return out.slice(0, max);
}

/**
 * The distinct EPDs reached after each of the first `plies` moves, in order; null when a move does not replay
 * (the game is then not counted: a dump game is legal, so this flags a broken input, never a guess).
 */
export function gameEpds(sans: readonly string[], plies: number = FILTERS.plies): string[] | null {
  const chess = new Chess();
  const seen = new Set<string>();
  const out: string[] = [];
  for (const san of sans.slice(0, plies)) {
    try {
      chess.move(san);
    } catch {
      return null;
    }
    const e = epdOf(chess.fen());
    if (!seen.has(e)) {
      seen.add(e);
      out.push(e);
    }
  }
  return out;
}

// ── targets: the opening lines' final EPDs ────────────────────────────────────────────────────────────────────

export interface OpeningLine {
  eco: string;
  name: string;
  pgn: string;
  /** Final EPD (the same replay as `openings.epd`: CA `replayOpening`), null when the line does not replay. */
  epd: string | null;
  plies: number;
}

/** The CC0 openings TSVs (`eco\tname\tpgn`), each line replayed to its final EPD. */
export function readOpeningLines(dir: string = OPENINGS_TSV_DIR): OpeningLine[] {
  const out: OpeningLine[] = [];
  for (const f of readdirSync(dir).filter((x) => /^[a-e]\.tsv$/.test(x)).sort()) {
    const rows = readFileSync(path.join(dir, f), "utf8").split("\n");
    for (const row of rows.slice(1)) {
      if (row.trim() === "") continue;
      const [eco, name, pgn] = row.split("\t");
      if (!eco || !name || !pgn) throw new Error(`${f}: a row without eco/name/pgn: ${JSON.stringify(row.slice(0, 80))}`);
      const r = replayOpening(pgn);
      out.push({ eco, name, pgn, epd: r.failedAt === null ? (r.epds.at(-1) ?? null) : null, plies: r.epds.length });
    }
  }
  return out;
}

// ── counting ──────────────────────────────────────────────────────────────────────────────────────────────────

export interface CountResult {
  read: number;
  counted: number;
  rejected: Record<RejectReason, number>;
  /** EPD → games reaching it (only EPDs with ≥ 1 game). */
  counts: Map<string, number>;
  /** yyyy-mm → counted games (from UTCDate/Date). */
  months: Map<string, number>;
  /** True when `maxGames` stopped the read. */
  capped: boolean;
}

export async function countPopularity(
  games: AsyncIterable<PgnGame> | Iterable<PgnGame>,
  targets: ReadonlySet<string>,
  opts: { maxGames?: number; plies?: number } = {},
): Promise<CountResult> {
  const plies = opts.plies ?? FILTERS.plies;
  const max = opts.maxGames ?? Number.POSITIVE_INFINITY;
  const r: CountResult = {
    read: 0,
    counted: 0,
    rejected: Object.fromEntries(REJECT_REASONS.map((k) => [k, 0])) as Record<RejectReason, number>,
    counts: new Map(),
    months: new Map(),
    capped: false,
  };
  for await (const g of games) {
    if (r.counted >= max) {
      r.capped = true;
      break;
    }
    r.read++;
    const why = rejectByHeaders(g.headers);
    if (why) {
      r.rejected[why]++;
      continue;
    }
    const epds = gameEpds(movetextSans(g.movetext, plies), plies);
    if (!epds || epds.length === 0) {
      r.rejected.moves++;
      continue;
    }
    r.counted++;
    for (const e of epds) if (targets.has(e)) r.counts.set(e, (r.counts.get(e) ?? 0) + 1);
    const date = /^(\d{4})\.(\d{2})\./.exec(g.headers.UTCDate ?? g.headers.Date ?? "");
    if (date) {
      const key = `${date[1]}-${date[2]}`;
      r.months.set(key, (r.months.get(key) ?? 0) + 1);
    }
  }
  return r;
}

// ── the committed file ────────────────────────────────────────────────────────────────────────────────────────

export const KINDS = ["monthly-dump", "stratified-sample"] as const;
export type PopularityKind = (typeof KINDS)[number];

export const ATTRIBUTION = "Opening popularity from the Lichess open database (CC0)";

const EpdKey = z.string().regex(/^[1-8pnbrqkPNBRQK/]{15,71} [wb] (-|K?Q?k?q?) (-|[a-h][36])$/);

export const PopularityFile = z.strictObject({
  $comment: z.string().min(20),
  v: z.literal(1),
  month: z.string().regex(/^\d{4}-\d{2}$/),
  kind: z.enum(KINDS),
  source: z.string().min(3).max(500),
  licence: z.string().min(3),
  attribution: z.literal(ATTRIBUTION),
  filters: z.strictObject({
    minElo: z.number().int(),
    maxElo: z.number().int(),
    speeds: z.array(z.string()),
    minBaseSeconds: z.number().int(),
    plies: z.number().int().min(1).max(60),
  }),
  games: z.strictObject({
    read: z.number().int().nonnegative(),
    counted: z.number().int().nonnegative(),
    rejected: z.record(z.enum(REJECT_REASONS as [RejectReason, ...RejectReason[]]), z.number().int().nonnegative()),
    maxGames: z.number().int().positive().nullable(),
    capped: z.boolean(),
  }),
  lines: z.strictObject({
    total: z.number().int().nonnegative(),
    targetEpds: z.number().int().nonnegative(),
    epdsReached: z.number().int().nonnegative(),
    unreplayable: z.array(z.string()),
  }),
  /** The 48 most-reached lines, for a human plausibility check (the apply step reads only `counts`). */
  top: z.array(z.strictObject({ eco: z.string(), name: z.string(), n: z.number().int().positive() })).max(48),
  counts: z.record(EpdKey, z.number().int().positive()),
});
export type PopularityFile = z.infer<typeof PopularityFile>;

export function commentFor(kind: PopularityKind, month: string): string {
  const what =
    kind === "stratified-sample"
      ? `Stratified CC0 sample, not the full monthly dump: tens of thousands of games instead of millions, so rarer lines read 0 until the owner's run over the full lichess_db_standard_rated_${month}.pgn.zst replaces this file.`
      : `Counted over the Lichess monthly dump lichess_db_standard_rated_${month}.pgn.zst (CC0).`;
  return `Opening popularity (phase-08 plan D8-19, 6.4 J8). ${what} counts: final EPD of an opening line (public/openings/*.tsv) → rated blitz/rapid games at 1600–2200 reaching it within the first 24 plies, once per game. Written by scripts/openings/popularity.ts --stdin; applied with --apply.`;
}

/** Builds the file (deterministic: EPD keys sorted, the top list by count then ECO then name). Pure. */
export function buildPopularityFile(
  r: CountResult,
  lines: readonly OpeningLine[],
  meta: { kind: PopularityKind; month: string; source: string; maxGames: number | null },
): PopularityFile {
  const targets = new Set(lines.flatMap((l) => (l.epd ? [l.epd] : [])));
  const counts = Object.fromEntries([...r.counts.entries()].filter(([e, c]) => c > 0 && targets.has(e)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  const top = lines
    .filter((l) => l.epd && (r.counts.get(l.epd) ?? 0) > 0)
    .map((l) => ({ eco: l.eco, name: l.name, n: r.counts.get(l.epd!)! }))
    .sort((a, b) => b.n - a.n || a.eco.localeCompare(b.eco) || a.name.localeCompare(b.name))
    .slice(0, 48);
  return PopularityFile.parse({
    $comment: commentFor(meta.kind, meta.month),
    v: 1,
    month: meta.month,
    kind: meta.kind,
    source: meta.source,
    licence: "CC0 1.0: the Lichess open database (database.lichess.org) and the lichess-org/chess-openings TSVs",
    attribution: ATTRIBUTION,
    filters: { minElo: FILTERS.minElo, maxElo: FILTERS.maxElo, speeds: [...FILTERS.speeds], minBaseSeconds: FILTERS.minBaseSeconds, plies: FILTERS.plies },
    games: { read: r.read, counted: r.counted, rejected: { ...r.rejected }, maxGames: meta.maxGames, capped: r.capped },
    lines: {
      total: lines.length,
      targetEpds: targets.size,
      epdsReached: Object.keys(counts).length,
      unreplayable: lines.filter((l) => !l.epd).map((l) => `${l.eco} ${l.name}`),
    },
    top,
    counts,
  });
}

/** The newest committed popularity file (by the month in its name). */
export function newestPopularityFile(dir: string = POPULARITY_DIR): string {
  const files = readdirSync(dir).filter((f) => POPULARITY_FILE_RE.test(f)).sort();
  const last = files.at(-1);
  if (!last) throw new SeedGuardError(`no popularity.<yyyy-mm>.json in ${path.relative(WEB_DIR, dir)}`);
  return path.join(dir, last);
}

export function readPopularityFile(file: string): PopularityFile {
  return PopularityFile.parse(JSON.parse(readFileSync(file, "utf8")));
}

// ── converters (mode 2) ───────────────────────────────────────────────────────────────────────────────────────

const pgnValue = (v: string) => v.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

/** One PGN game as text (headers in the given order, a blank line, the movetext, a blank line). */
export function pgnText(headers: Readonly<Record<string, string>>, movetext: string): string {
  const head = Object.entries(headers)
    .map(([k, v]) => `[${k} "${pgnValue(v)}"]`)
    .join("\n");
  return `${head}\n\n${movetext.trim()}\n\n`;
}

const SampleCell = z.object({
  key: z.string(),
  items: z.array(z.object({ headers: z.record(z.string(), z.string()), movetext: z.string() })),
});

/** One line of P6's `closed-cells.jsonl` → its games as PGN text. */
export function cellLineToPgn(line: string): string[] {
  const cell = SampleCell.parse(JSON.parse(line));
  return cell.items.map((g) => pgnText(g.headers, g.movetext));
}

const PoolGame = z.object({
  moves: z.string(),
  speed: z.string(),
  status: z.string(),
  winner: z.enum(["white", "black"]).optional(),
  clock: z.object({ initial: z.number().int(), increment: z.number().int() }).optional(),
});
const PoolFile = z.object({ $comment: z.string(), games: z.array(PoolGame) });

const capitalised = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * A `cc0-pool.json` game → PGN. The pool's own comment says its games are rated standard Lichess games; it keeps no
 * ratings, so no Elo header is written (the rating filter then rejects them; nothing is invented).
 */
export function poolGameToPgn(g: z.infer<typeof PoolGame>): string {
  const result = g.winner === "white" ? "1-0" : g.winner === "black" ? "0-1" : /^(draw|stalemate)$/.test(g.status) ? "1/2-1/2" : "*";
  const headers: Record<string, string> = { Event: `Rated ${capitalised(g.speed)} game`, Variant: "Standard", Result: result };
  if (g.clock) headers.TimeControl = `${g.clock.initial}+${g.clock.increment}`;
  const sans = g.moves.trim().split(/\s+/).filter(Boolean);
  const body = sans.map((s, i) => (i % 2 === 0 ? `${i / 2 + 1}. ${s}` : s)).join(" ");
  return pgnText(headers, `${body} ${result}`);
}

/** Streams a source file as PGN text chunks (`.jsonl` cells or a `{games}` pool). */
export async function* sourceToPgn(file: string): AsyncGenerator<string> {
  if (file.endsWith(".jsonl")) {
    const rl = createInterface({ input: createReadStream(file, "utf8"), crlfDelay: Infinity });
    for await (const line of rl) {
      if (line.trim() === "") continue;
      for (const g of cellLineToPgn(line)) yield g;
    }
    return;
  }
  const pool = PoolFile.parse(JSON.parse(readFileSync(file, "utf8")));
  for (const g of pool.games) yield poolGameToPgn(g);
}

// ── apply (mode 3) ────────────────────────────────────────────────────────────────────────────────────────────

export interface PopularityRow {
  id: bigint;
  slug: string | null;
  eco: string;
  name: string;
  epd: string | null;
  popularity: number;
  isMainline: boolean;
  isActive: boolean;
  moveCount: number;
}

export interface ZeroMainline {
  slug: string | null;
  eco: string;
  name: string;
  reason: "beyond_ply_window" | "not_reached_in_sample";
}

export interface PopularityPlan {
  updates: { id: bigint; eco: string; popularity: number }[];
  unchanged: number;
  /** Active mainlines whose popularity is 0 after the apply, with the reason. */
  zeroMainlines: ZeroMainline[];
  /** Rows without an `epd` (P3's backfill has not run, or the line does not replay): left as they are. */
  noEpd: { slug: string | null; eco: string; name: string }[];
}

/** Pure: the target popularity of every row and the rows to write. */
export function planPopularity(rows: readonly PopularityRow[], file: Pick<PopularityFile, "counts" | "filters">): PopularityPlan {
  const plan: PopularityPlan = { updates: [], unchanged: 0, zeroMainlines: [], noEpd: [] };
  for (const row of rows) {
    if (row.epd === null) {
      plan.noEpd.push({ slug: row.slug, eco: row.eco, name: row.name });
      continue;
    }
    const target = file.counts[row.epd] ?? 0;
    if (target === row.popularity) plan.unchanged++;
    else plan.updates.push({ id: row.id, eco: row.eco, popularity: target });
    if (target === 0 && row.isMainline && row.isActive) {
      plan.zeroMainlines.push({
        slug: row.slug,
        eco: row.eco,
        name: row.name,
        reason: row.moveCount > file.filters.plies ? "beyond_ply_window" : "not_reached_in_sample",
      });
    }
  }
  return plan;
}

export interface ApplyResult {
  plan: PopularityPlan;
  counts: { rows: number; update: number; unchanged: number; written: number; mainlines: number; mainlinesPositive: number; zeroMainlines: number; noEpd: number };
  tags: string[];
}

export async function runPopularity(db: PrismaClient, file: PopularityFile, opts: { apply: boolean; fileName: string }): Promise<ApplyResult> {
  const rows = await db.$queryRaw<PopularityRow[]>(Prisma.sql`
    SELECT id, slug, eco, name, epd, popularity, "isMainline", "isActive", "moveCount" FROM openings ORDER BY id`);
  const plan = planPopularity(rows, file);
  let written = 0;
  if (opts.apply) {
    for (let i = 0; i < plan.updates.length; i += BATCH_SIZE) {
      const chunk = plan.updates.slice(i, i + BATCH_SIZE);
      written += n(
        await db.$executeRaw(Prisma.sql`
          UPDATE openings o SET popularity = v.p
          FROM (SELECT unnest(${chunk.map((u) => u.id)}::bigint[]) AS id, unnest(${chunk.map((u) => u.popularity)}::int[]) AS p) v
          WHERE o.id = v.id AND o.popularity IS DISTINCT FROM v.p`),
      );
    }
  }
  const mainlines = rows.filter((r) => r.isMainline && r.isActive);
  const counts = {
    rows: rows.length,
    update: plan.updates.length,
    unchanged: plan.unchanged,
    written,
    mainlines: mainlines.length,
    mainlinesPositive: mainlines.length - plan.zeroMainlines.length - mainlines.filter((r) => r.epd === null).length,
    zeroMainlines: plan.zeroMainlines.length,
    noEpd: plan.noEpd.length,
  };
  const letters = [...new Set(plan.updates.map((u) => u.eco.charAt(0).toLowerCase()).filter((l) => /^[a-e]$/.test(l)))].sort();
  const tags = written > 0 ? ["openings", ...letters.map((l) => `openings:${l}`), "catalog-version"] : [];
  if (opts.apply && written > 0) {
    await audit(db, {
      category: "SYSTEM",
      action: AUDIT_ACTION,
      actorKind: "SYSTEM",
      targetType: "backfill",
      targetId: "openings_popularity",
      meta: { file: opts.fileName, ...counts },
    });
  }
  return { plan, counts, tags };
}

// ── CLI ───────────────────────────────────────────────────────────────────────────────────────────────────────

export interface PopularityCli {
  mode: "count" | "convert" | "apply";
  apply: boolean;
  toPgn: string[];
  maxGames: number | null;
  month: string | null;
  kind: PopularityKind;
  source: string | null;
  out: string | null;
  file: string | null;
  report: string | null;
  revalidateUrl: string | undefined;
}

const VALUE_OPTIONS = new Set(["to-pgn", "max-games", "month", "kind", "source", "out", "file", "report", "revalidate-url"]);

/** `--key=value` or `--key value`; `--stdin`, `--apply`, `--dry-run`. Unknown arguments throw. */
export function parsePopularityArgs(argv: readonly string[]): PopularityCli {
  const values = new Map<string, string[]>();
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") continue;
    const eq = /^--([a-z-]+)=(.*)$/.exec(a);
    const bare = /^--([a-z-]+)$/.exec(a);
    if (eq && VALUE_OPTIONS.has(eq[1]!)) values.set(eq[1]!, [...(values.get(eq[1]!) ?? []), eq[2]!]);
    else if (bare && VALUE_OPTIONS.has(bare[1]!) && i + 1 < argv.length) values.set(bare[1]!, [...(values.get(bare[1]!) ?? []), argv[++i]!]);
    else if (a === "--stdin" || a === "--apply" || a === "--dry-run") flags.add(a);
    else throw new SeedGuardError(`unknown argument ${a}`);
  }
  const one = (k: string) => values.get(k)?.at(-1) ?? null;
  const toPgn = values.get("to-pgn") ?? [];
  const modes = [flags.has("--stdin"), toPgn.length > 0, flags.has("--apply") || flags.has("--dry-run")].filter(Boolean).length;
  if (modes > 1) throw new SeedGuardError("choose one mode: --stdin (count), --to-pgn=<file> (convert), or --apply/--dry-run (apply)");
  if (flags.has("--apply") && flags.has("--dry-run")) throw new SeedGuardError("pass either --apply or --dry-run, not both");
  const maxRaw = one("max-games");
  if (maxRaw !== null && !/^[1-9]\d{0,8}$/.test(maxRaw)) throw new SeedGuardError("--max-games must be a positive integer");
  const month = one("month");
  if (month !== null && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new SeedGuardError("--month must be yyyy-mm");
  const kind = one("kind") ?? "stratified-sample";
  if (!(KINDS as readonly string[]).includes(kind)) throw new SeedGuardError(`--kind must be one of ${KINDS.join(", ")}`);
  return {
    mode: flags.has("--stdin") ? "count" : toPgn.length > 0 ? "convert" : "apply",
    apply: flags.has("--apply"),
    toPgn,
    maxGames: maxRaw === null ? null : Number(maxRaw),
    month,
    kind: kind as PopularityKind,
    source: one("source"),
    out: one("out"),
    file: one("file"),
    report: one("report"),
    revalidateUrl: one("revalidate-url") ?? undefined,
  };
}

/** The month most counted games were played in. */
export function dominantMonth(months: ReadonlyMap<string, number>): string | null {
  let best: [string, number] | null = null;
  for (const [m, c] of months) if (!best || c > best[1] || (c === best[1] && m > best[0])) best = [m, c];
  return best?.[0] ?? null;
}

async function writeStdout(chunk: string): Promise<void> {
  if (!process.stdout.write(chunk)) await new Promise<void>((resolve) => process.stdout.once("drain", resolve));
}

async function main() {
  const cli = parsePopularityArgs(process.argv.slice(2));
  const log = (l: string) => console.error(l);

  if (cli.mode === "convert") {
    process.stdout.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EPIPE") process.exit(0);
      throw err;
    });
    for (const f of cli.toPgn) for await (const g of sourceToPgn(path.resolve(f))) await writeStdout(g);
    return;
  }

  if (cli.mode === "count") {
    if (!cli.source) throw new SeedGuardError("--source=<what was piped in> is required (it is written into the file)");
    const lines = readOpeningLines();
    const targets = new Set(lines.flatMap((l) => (l.epd ? [l.epd] : [])));
    log(`targets  ${lines.length} opening lines, ${targets.size} distinct final EPDs`);
    const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
    const r = await countPopularity(readPgnGames(rl), targets, { maxGames: cli.maxGames ?? undefined });
    rl.close();
    if (r.capped) process.stdin.destroy();
    const month = cli.month ?? dominantMonth(r.months);
    if (!month) throw new SeedGuardError("no game carried a UTCDate/Date; pass --month=yyyy-mm");
    const file = buildPopularityFile(r, lines, { kind: cli.kind, month, source: cli.source, maxGames: cli.maxGames });
    const out = path.resolve(cli.out ?? path.join(POPULARITY_DIR, `popularity.${month}.json`));
    writeFileSync(out, `${JSON.stringify(file, null, 2)}\n`);
    log(`games    read ${r.read}, counted ${r.counted}, rejected ${JSON.stringify(r.rejected)}${r.capped ? " (stopped at --max-games)" : ""}`);
    log(`epds     ${file.lines.epdsReached} of ${file.lines.targetEpds} reached`);
    log(`wrote    ${path.relative(process.cwd(), out)}`);
    return;
  }

  const fileName = cli.file ? path.resolve(cli.file) : newestPopularityFile();
  const file = readPopularityFile(fileName);
  const { db } = await openP8Db(log);
  try {
    log(cli.apply ? "mode     APPLY" : "mode     dry run (pass --apply to write)");
    log(`file     ${path.basename(fileName)} (${file.kind}, ${file.games.counted} games, ${file.lines.epdsReached} EPDs)`);
    const r = await runPopularity(db, file, { apply: cli.apply, fileName: path.basename(fileName) });
    log(`counts   ${JSON.stringify(r.counts)}`);
    const byReason = (why: ZeroMainline["reason"]) => r.plan.zeroMainlines.filter((z) => z.reason === why).length;
    log(`zero     ${r.counts.zeroMainlines} active mainline(s) at 0: ${byReason("not_reached_in_sample")} not reached in the games, ${byReason("beyond_ply_window")} longer than ${file.filters.plies} plies`);
    for (const z of r.plan.zeroMainlines.slice(0, 10)) log(`  0      ${z.eco} ${z.name} (${z.reason})`);
    if (r.plan.zeroMainlines.length > 10) log(`  …      ${r.plan.zeroMainlines.length - 10} more${cli.report ? "" : " (pass --report=<path> for the full list)"}`);
    for (const x of r.plan.noEpd.slice(0, 10)) log(`  no epd ${x.eco} ${x.name}`);
    if (cli.report) {
      writeFileSync(cli.report, `${JSON.stringify({ file: path.basename(fileName), counts: r.counts, zeroMainlines: r.plan.zeroMainlines, noEpd: r.plan.noEpd }, null, 2)}\n`);
      log(`report   ${cli.report}`);
    }
    if (cli.apply) for (const line of await revalidateTags(cli.revalidateUrl, r.tags)) log(line);
  } finally {
    await db.$disconnect();
  }
}

if (isEntryPoint(import.meta.url)) main().catch((err) => reportFailure("openings-popularity", err));
