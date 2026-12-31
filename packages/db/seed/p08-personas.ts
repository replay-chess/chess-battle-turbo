// Phase 8 persona writer (phase-08 plan 6.6; testing X4). scripts/dev/personas.ts calls it after P1's billing
// UPDATE, P3's game clear, P4's state and P5's state:
//   - clearP08State: the user's lesson_progress rows (every reset runs it; games, cards and P5 rows are cleared by
//     the earlier steps);
//   - writeP08Persona: the state of ./p08-persona-states.ts on the catalogue the product's pipelines built (the
//     Opera lesson from J7, the Italian drill line from J8, the verified practice positions from B11). A missing
//     lesson, opening or position fails the reset before anything is written.
// The domain rules are not re-implemented: the opening card key and its first GOOD schedule come from
// @repo/chess-training (items, fsrs), and the legend game's moves go through the web's own checkpoint path; the web
// persona tool wires them as `P08Deps` (apps/web/scripts/dev/p08-deps.ts).
import { createHash } from "node:crypto";
import { Chess } from "chess.js";
import type { PrismaClient } from "#generated";
import { Prisma } from "#generated";
import { buildGameMeta } from "../src/json/game-meta";
import { buildLessonCheckpoints } from "../src/json/lesson-checkpoints";
import { createLiveGame } from "../src/games/createLiveGame";
import { MAX_TARGET_USERS } from "../prisma/seed-guards";
import { getP08PersonaState, type P08PersonaState } from "./p08-persona-states";
import { checkTripwire, SeedGuardError } from "./target";
import { SHARED_LETTER_EMAIL } from "./writer";

export interface P08CardSchedule {
  due: Date;
  stability: number;
  difficulty: number;
  elapsedDays: number;
  scheduledDays: number;
  learningSteps: number;
  reps: number;
  lapses: number;
  state: "NEW" | "LEARNING" | "REVIEW" | "RELEARNING";
  lastReview: Date | null;
  mastery: number;
}

export interface P08Deps {
  /** "o_" + sqid(openingId) (@repo/chess-training/items `openingItemKey`). */
  openingItemKey(openingId: bigint): string;
  /** A new card graded GOOD at `at` (@repo/chess-training/fsrs `scheduleCard(newCardRow(at), "GOOD", at, prefs)`). */
  goodCard(at: Date, timeZone: string, itemKey: string): P08CardSchedule;
  /** The bot-game checkpoint the routes run (POST /api/games/[ref]/checkpoint): saves `moves` on the member's game. */
  checkpoint(db: PrismaClient, ref: string, userId: bigint, body: { rev: number; moves: string[]; clocksMs: number[]; assists: { hints: number; undos: number } }): Promise<{ applied: boolean }>;
}

export interface P08WriteOptions {
  now?: Date;
  deps: P08Deps;
  log?: (line: string) => void;
}

export interface P08PersonaReport {
  lessons: number;
  cards: number;
  gameRef: string | null;
}

const MIN_MS = 60_000;
const DAY_MS = 86_400_000;
const BOT_USER_CODE = "CHESS_BOT_001";
/** P2's default bot level (D8-9 last fallback). */
const DEFAULT_BOT_ELO = 1400;
const BOT_GAME_EXPIRY_MS = 7 * DAY_MS;

function refuseShared(email: string): void {
  if (SHARED_LETTER_EMAIL.test(email)) throw new SeedGuardError(`refusing: ${email} is a shared e2e user; personas run on pool users or S`);
}

/** A UUID (v4 layout) derived from a key: the persona's run ids are the same on every reset. */
export function p08SeededUuid(key: string): string {
  const h = createHash("sha256").update(`p8-persona:${key}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** The plies after a verified position's FEN in its stored score (the legend's moves and the real replies). */
export function continuationUcis(pgn: string, startPly: number, plies: number): string[] {
  const c = new Chess();
  c.loadPgn(pgn);
  const moves = c.history({ verbose: true });
  const out = moves.slice(startPly, startPly + plies).map((m) => m.from + m.to + (m.promotion ?? ""));
  if (out.length !== plies) throw new SeedGuardError(`the score has only ${moves.length - startPly} plies after the position`);
  return out;
}

async function memberOf(db: PrismaClient, email: string): Promise<{ id: bigint; name: string; timeZone: string }> {
  const rows = await db.$queryRaw<{ id: bigint; name: string; timeZone: string | null }[]>(Prisma.sql`
    SELECT id, name, "timeZone" FROM users WHERE email = ${email}`);
  const r = rows[0];
  if (!r) throw new SeedGuardError(`no users row for ${email}; provision it first`);
  return { id: r.id, name: r.name, timeZone: r.timeZone ?? "UTC" };
}

/** Removes the user's P8 rows (lesson progress). Games, cards and the P5 rows are cleared by the earlier reset steps. */
export async function clearP08State(db: PrismaClient, email: string, opts: { log?: (line: string) => void } = {}): Promise<number> {
  refuseShared(email);
  await checkTripwire(db, MAX_TARGET_USERS);
  const n = await db.$executeRaw(Prisma.sql`
    DELETE FROM lesson_progress WHERE "userId" = (SELECT id FROM users WHERE email = ${email})`);
  opts.log?.(`[personas] p8 cleared: ${n} lesson progress row(s)`);
  return n;
}

/** Everything a state needs from the catalogue, read (and checked) before the first write. */
async function loadCatalogue(db: PrismaClient, state: P08PersonaState) {
  const lessons = new Map<string, { id: bigint; contentVersion: number; endPly: number; startPly: number }>();
  for (const l of state.lessons) {
    const row = await db.lesson.findUnique({ where: { slug: l.lesson }, select: { id: true, contentVersion: true, endPly: true, startPly: true } });
    if (!row) throw new SeedGuardError(`lesson ${l.lesson} is not built; run apps/web/scripts/lessons/build.ts --apply first`);
    if (l.lastPly !== null && (l.lastPly < row.startPly || l.lastPly > row.endPly)) throw new SeedGuardError(`lastPly ${l.lastPly} is outside ${l.lesson}`);
    lessons.set(l.lesson, row);
  }
  const openings = new Map<string, { id: bigint; line: string }>();
  for (const c of state.openingCards) {
    const row = await db.opening.findUnique({ where: { slug: c.opening }, select: { id: true, drillLine: true, isActive: true } });
    if (!row?.isActive || !row.drillLine) throw new SeedGuardError(`opening ${c.opening} has no drill line; run apps/web/scripts/openings/enrich.ts --apply first`);
    openings.set(c.opening, { id: row.id, line: row.drillLine });
  }
  let position: { id: bigint; fen: string; pgn: string; startPly: number; heroSide: "w" | "b"; initial: number; increment: number; title: string; year: number | null; meta: { prefixSans: string | null } } | null = null;
  if (state.legendGame) {
    const p = await db.chessPosition.findUnique({
      where: { slug: state.legendGame.position },
      select: { id: true, fen: true, pgn: true, startPly: true, heroSide: true, defaultInitialSec: true, defaultIncrementSec: true, title: true, year: true, prefixSans: true, verifiedAt: true, isActive: true },
    });
    if (!p?.isActive || !p.verifiedAt || !p.pgn || p.startPly === null || !p.heroSide) {
      throw new SeedGuardError(`position ${state.legendGame.position} is not verified; run apps/web/scripts/backfill/legend-practice-seed.ts --apply first`);
    }
    position = {
      id: p.id, fen: p.fen, pgn: p.pgn, startPly: p.startPly, heroSide: p.heroSide === "b" ? "b" : "w",
      initial: p.defaultInitialSec ?? 300, increment: p.defaultIncrementSec ?? 3, title: p.title ?? "", year: p.year, meta: { prefixSans: p.prefixSans },
    };
  }
  return { lessons, openings, position };
}

export async function writeP08Persona(db: PrismaClient, email: string, personaName: string, opts: P08WriteOptions): Promise<P08PersonaReport> {
  refuseShared(email);
  const state = getP08PersonaState(personaName);
  const now = opts.now ?? new Date();
  await checkTripwire(db, MAX_TARGET_USERS);
  const member = await memberOf(db, email);
  const cat = await loadCatalogue(db, state);
  const report: P08PersonaReport = { lessons: 0, cards: 0, gameRef: null };

  await db.$transaction(async (tx) => {
    await tx.$executeRaw(Prisma.sql`DELETE FROM lesson_progress WHERE "userId" = ${member.id}`);
    for (const l of state.lessons) {
      const lesson = cat.lessons.get(l.lesson)!;
      const startedAt = new Date(now.getTime() - l.startedMinutesAgo * MIN_MS);
      await tx.lessonProgress.create({
        data: {
          userId: member.id, lessonId: lesson.id, status: l.status, lastPly: l.lastPly, contentVersion: lesson.contentVersion,
          bestStars: l.bestStars, lastStars: l.lastStars, attempts: l.attempts, checkpoints: buildLessonCheckpoints(l.checkpoints),
          runId: p08SeededUuid(`${email}:${state.name}:${l.lesson}`), lastSeq: l.lastSeq, startedAt,
          runCompletedAt: l.status === "COMPLETED" ? now : null, completedAt: l.status === "COMPLETED" ? now : null,
        },
      });
      report.lessons++;
    }
    for (const c of state.openingCards) {
      const o = cat.openings.get(c.opening)!;
      const itemKey = opts.deps.openingItemKey(o.id);
      const created = new Date(now.getTime() - c.createdDaysAgo * DAY_MS);
      const s = opts.deps.goodCard(created, member.timeZone, itemKey);
      const line = o.line.split(" ").slice(0, 20).join(" ");
      // Plan 8.8: user colour = the side of the last ply of the opening's pgn; for a card it is the drill's orientation.
      const pgnRow = await tx.opening.findUnique({ where: { id: o.id }, select: { pgn: true } });
      const book = new Chess();
      book.loadPgn(pgnRow!.pgn);
      const orient = book.history().length % 2 === 1 ? "w" : "b";
      await tx.trainingCard.create({
        data: {
          userId: member.id, deck: "OPENING", kind: "OPENING_LINE", itemKey, openingId: o.id, fen: new Chess().fen(), solution: line,
          orient, theme: "opening", due: new Date(now.getTime() + c.dueOffsetMs), stability: s.stability, difficulty: s.difficulty,
          elapsedDays: s.elapsedDays, scheduledDays: s.scheduledDays, learningSteps: s.learningSteps, reps: s.reps, lapses: s.lapses,
          state: s.state, lastReview: s.lastReview, mastery: s.mastery, createdAt: created,
        },
      });
      report.cards++;
    }
    if (state.masteryEwma) {
      for (const [theme, ewma] of Object.entries(state.masteryEwma)) {
        const n = await tx.$executeRaw(Prisma.sql`UPDATE theme_mastery SET ewma = ${ewma} WHERE "userId" = ${member.id} AND theme = ${theme}`);
        if (n !== 1) throw new SeedGuardError(`no ${theme} theme_mastery row to adjust (the P5 state did not write it)`);
      }
    }
  });

  if (state.legendGame && cat.position) {
    const p = cat.position;
    const bot = await db.user.findUnique({ where: { code: BOT_USER_CODE }, select: { id: true } });
    const me = { userId: member.id, name: member.name.slice(0, 40), rating: null };
    const prefix = (p.meta.prefixSans ?? "").split(" ").filter(Boolean);
    const kept = prefix.slice(-120);
    const startMoveNo = Math.floor((p.startPly - kept.length) / 2) + 1;
    const game = await createLiveGame(db, {
      mode: "LEGEND_BOT",
      creatorId: member.id,
      opponentId: bot?.id ?? null,
      white: p.heroSide === "w" ? me : null,
      black: p.heroSide === "b" ? me : null,
      bot: { elo: DEFAULT_BOT_ELO, userId: bot?.id ?? null },
      startingFen: p.fen,
      initialTimeSeconds: p.initial,
      incrementSeconds: p.increment,
      status: "IN_PROGRESS",
      phase: "PLAYING",
      studySeconds: 0,
      rated: false,
      chessPositionId: p.id,
      meta: buildGameMeta({
        v: 1,
        header: p.year ? `${p.title} · ${p.year}`.slice(0, 80) : p.title.slice(0, 80),
        prefixSan: kept,
        prefixStartMoveNo: Math.max(1, startMoveNo),
        position: { name: p.title.slice(0, 80), event: null, year: p.year, afterLabel: null, legendSide: p.heroSide },
        entry: "catalogue",
      }),
      expiresAt: new Date(now.getTime() + BOT_GAME_EXPIRY_MS),
      now,
    });
    const moves = continuationUcis(p.pgn, p.startPly, state.legendGame.plies);
    const clocksMs = moves.map((_, i) => p.initial * 1000 - (i + 1) * 4000 + Math.floor(i / 2) * p.increment * 1000);
    const r = await opts.deps.checkpoint(db, game.ref, member.id, { rev: 1, moves, clocksMs, assists: { hints: 0, undos: 0 } });
    if (!r.applied) throw new SeedGuardError(`the checkpoint of ${game.ref} was not applied`);
    report.gameRef = game.ref;
  }
  opts.log?.(`[personas] p8 ${state.name}: ${report.lessons} lesson row(s), ${report.cards} opening card(s)${report.gameRef ? `, legend game ${report.gameRef}` : ""}`);
  return report;
}
