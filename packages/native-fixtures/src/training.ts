// The Train area: today's plan, the Mistake Bank page, runner sessions, themes and the weakness profile. Built with
// the pure server libraries from the simulated training month in bank.ts.
import { readFileSync } from "node:fs";
import { computeSideInputs, WEAKNESS_INPUTS_VERSION } from "@repo/chess-analysis/weakness-inputs";
import { capState, servedByDay, waitingLine, type ServedDay } from "@repo/chess-training/caps";
import { addDaysToKey, dayKey, dayStart } from "@repo/chess-training/day";
import { explainItem, stepHints, type ExplainInput } from "@repo/chess-training/explain";
import { newCardRow, previewAfterAgain, previewAll } from "@repo/chess-training/fsrs";
import type { GradeKey } from "@repo/chess-training/grade";
import { atLabel, dayLabel, playedAtLabel, releaseLabel, trainingDayLabel, weekdayLabel } from "@repo/chess-training/labels";
import { applyThemeAttempt, themePct, type ThemeMasteryState } from "@repo/chess-training/mastery";
import { buildDailyPlan, focusTheme, planCta, planFootnote, planMinutes, planDoneCount, planStepStatuses, type PlanTheme } from "@repo/chess-training/plan";
import { ratePuzzle } from "@repo/chess-training/rating";
import { mulberry32, orderDueQueue, queueLabel } from "@repo/chess-training/session";
import { applyStreak, displayedStreak, streakAria, streakWeek, type StreakState } from "@repo/chess-training/streak";
import { PICKER_THEMES, themeGroup, themeLabel, themePluralLabel, weaknessLabel } from "@repo/chess-training/themes";
import { buildPayload, computeWeakness, patternSlug, type WeaknessGameInput } from "@repo/chess-training/weakness/index";
import { weaknessMatchTheme } from "@repo/chess-training/weakness/drill";
import { verifiedHeadline } from "@repo/chess-training/weakness/headline";
import { loadBaseline } from "@repo/chess-training/baselines/load";
import type { BankPage, BankRow, SessionPayload, SessionSummary, ThemeOption, TrainItem, TrainToday } from "@repo/contracts/http/train";
import type { WeaknessPayload } from "@repo/contracts/http/weakness";
import { ATTEMPTS, CAP, CARDS, dueCards, JOINED, NEW_PER_DAY, PREFS, type BankCard } from "./bank";
import { graded } from "./grade";
import { LIBRARY, ratingState, type LibGame } from "./library";
import { DAY_START_HOUR, minutes, must, NOW, NOW_ISO, NOW_MS, refOf, TZ } from "./util";
import { replayUci } from "@repo/chess-analysis/replay";

export const TODAY = dayKey(NOW, TZ, DAY_START_HOUR);
const TODAY_END = dayStart(addDaysToKey(TODAY, 1), TZ, DAY_START_HOUR);

// ── Puzzles: real CC0 puzzles near the member's rating ─────────────────────────────────────────────────────────
export type Puzzle = { id: string; fen: string; moves: string[]; rating: number; theme: string };
type PuzzleFile = { theme: string; with: [string, string, string, number, string][] };

const PUZZLES = new URL("../../chess-fixtures/puzzles/", import.meta.url);
const puzzleFile = (name: string): PuzzleFile["with"] => (JSON.parse(readFileSync(new URL(`${name}.json`, PUZZLES), "utf8")) as PuzzleFile).with;

/** Easiest first. `defensiveMove` has no file of its own: it is a tag on puzzles of the length files. */
export function puzzlesOf(theme: string): Puzzle[] {
  const rows = theme === "defensiveMove" ? [...puzzleFile("oneMove"), ...puzzleFile("short"), ...puzzleFile("long")].filter((r) => r[4].split(" ").includes(theme)) : puzzleFile(theme);
  return rows.map(([id, fen, moves, rating]) => ({ id, fen, moves: moves.split(" "), rating, theme })).sort((a, b) => a.rating - b.rating);
}

const TRAINED = ["fork", "pin", "hangingPiece", "mateIn2", "backRankMate", "discoveredAttack", "skewer"] as const;
/** The member's strength per theme: puzzles near it are solved half of the time. */
const STRENGTH: Record<(typeof TRAINED)[number], number> = { fork: 1300, pin: 1330, hangingPiece: 1480, mateIn2: 1390, backRankMate: 1560, discoveredAttack: 1240, skewer: 1290 };

export type PuzzleAttempt = { at: Date; day: string; puzzle: Puzzle; solved: boolean; delta: number };
export const PUZZLE_ATTEMPTS: PuzzleAttempt[] = [];
const mastery = new Map<string, ThemeMasteryState>();
const NO_MASTERY: ThemeMasteryState = { attempts: 0, firstTry: 0, ewma: 0, milestonePct: 0 };
let puzzleState = { r: 1180, rd: 180, vol: 0.06 };

const random = mulberry32(2026);
const trainedDays = Array.from(new Set(ATTEMPTS.map((a) => a.day)));
const pools = new Map(TRAINED.map((t) => [t, puzzlesOf(t)] as const));
trainedDays.forEach((day, d) => {
  for (let i = 0; i < 6; i++) {
    const theme = must(TRAINED[(d + (i < 3 ? 0 : 1)) % TRAINED.length]);
    const pool = must(pools.get(theme));
    const near = [...pool].sort((a, b) => Math.abs(a.rating - puzzleState.r) - Math.abs(b.rating - puzzleState.r));
    const puzzle = must(near[(d * 3 + i) % 12]);
    const solved = random() < 1 / (1 + 10 ** ((puzzle.rating - STRENGTH[theme]) / 400));
    const next = ratePuzzle(puzzleState, puzzle.rating, solved ? 1 : 0);
    PUZZLE_ATTEMPTS.push({ at: new Date(Date.parse(`${day}T19:10:00Z`) + minutes(i * 1.4)), day, puzzle, solved, delta: next.delta });
    puzzleState = { r: next.r, rd: next.rd, vol: next.vol };
    mastery.set(theme, applyThemeAttempt(mastery.get(theme) ?? NO_MASTERY, solved));
  }
});
export const PUZZLE_RATING = Math.round(puzzleState.r);

for (const a of ATTEMPTS) {
  const key = a.card.mistake.primaryTheme;
  mastery.set(key, applyThemeAttempt(mastery.get(key) ?? NO_MASTERY, a.firstTry));
}

// ── Streak ─────────────────────────────────────────────────────────────────────────────────────────────────────
let streak: StreakState = { dayStreak: 0, dayStreakBest: 0, lastActiveDay: null } as StreakState;
for (const day of trainedDays) streak = applyStreak(streak, day);
export const STREAK = { current: displayedStreak(streak, TODAY), best: Math.max(streak.dayStreakBest, displayedStreak(streak, TODAY)) };

// ── Shared pieces ──────────────────────────────────────────────────────────────────────────────────────────────
const lastMoveOf = (uci: string | null): [string, string] | null => (uci ? [uci.slice(0, 2), uci.slice(2, 4)] : null);
/** The position the member moves in (the stored one is before the opponent's move). */
export const fenOfCard = (c: BankCard): string => must(c.game.replay.fens[c.ply]);
const setupOf = (c: BankCard): string | null => (c.ply > 0 ? must(c.game.replay.uci[c.ply - 1]) : null);
const opponentOf = (c: BankCard): string => c.game.opponent.name.slice(0, 40);
const whenOf = (c: BankCard): string => playedAtLabel(new Date(c.game.playedAt), NOW, TZ);
const judgement = (c: BankCard) => c.mistake.judgement.toLowerCase() as BankRow["judgement"];

export function bankRow(c: BankCard): BankRow {
  const isDue = c.due <= NOW;
  return {
    cardRef: c.key,
    fen: fenOfCard(c),
    orient: c.game.you,
    lastMove: lastMoveOf(setupOf(c)) as BankRow["lastMove"],
    theme: { key: c.mistake.primaryTheme, label: themeLabel(c.mistake.primaryTheme) },
    judgement: judgement(c),
    playedSan: must(c.game.replay.san[c.ply]),
    moveNo: c.mistake.moveNumber,
    opponent: opponentOf(c),
    playedAtLabel: whenOf(c),
    phase: c.mistake.phase.toLowerCase() as BankRow["phase"],
    source: c.mistake.source === "MISSED_PUNISH" ? "missed" : "own",
    mastery: c.mastery,
    isDue,
    nextLabel: isDue ? null : dayLabel(c.due, NOW, TZ, { dayStartHour: DAY_START_HOUR }),
    skippedToday: false,
    occurrences: 1,
    gameRef: c.game.ref,
    gamePly: c.ply,
  };
}

/** Due cards in the server's queue order. */
export function dueQueue(cards: readonly BankCard[] = CARDS): BankCard[] {
  const due = cards.filter((c) => c.due <= NOW);
  const ordered = orderDueQueue(due.map((c) => ({ key: c.key, kind: c.mistake.isPuzzle ? "MISTAKE" : "REVIEW_POSITION", card: c.row, lastPlayedAt: new Date(c.game.playedAt) })), NOW);
  return ordered.map((o) => must(due.find((c) => c.key === o.key)));
}

function capInputs(cards: readonly BankCard[]) {
  const due = cards.filter((c) => c.due <= NOW);
  const isNew = (c: BankCard) => c.row.state === "NEW";
  return { cap: CAP, newPerDay: NEW_PER_DAY, bankReviewed: 0, newIntroduced: 0, dueReview: due.filter((c) => !isNew(c)).length, dueNew: due.filter(isNew).length };
}

export function capOf(cards: readonly BankCard[] = CARDS) {
  return capState(capInputs(cards));
}

function batches(cards: readonly BankCard[]): ServedDay[] {
  return servedByDay({
    ...capInputs(cards),
    arrivals: cards.filter((c) => c.due > NOW).map((c) => ({ at: c.due, isNew: c.row.state === "NEW", n: 1 })),
    now: NOW,
    timeZone: TZ,
    dayStartHour: DAY_START_HOUR,
    today: TODAY,
    todayEnd: TODAY_END,
  });
}

function nextBatch(days: readonly ServedDay[]): BankPage["nextBatch"] {
  const next = days[0];
  if (!next) return null;
  return {
    at: next.at.toISOString(),
    atLabel: atLabel(next.at, TZ),
    count: next.n,
    whenLabel: releaseLabel(next.at, NOW, TZ),
    dayStartHour: DAY_START_HOUR,
    dayKey: next.key,
    todayKey: TODAY,
    todayEndsAt: TODAY_END.toISOString(),
  };
}

function upcoming(days: readonly ServedDay[]): BankPage["upcoming"] {
  const out: BankPage["upcoming"] = [];
  let nextWeek = 0;
  for (const d of days) {
    if (d.offset >= 1 && d.offset <= 6) out.push({ label: trainingDayLabel(d.key, TODAY, TODAY, { long: true }), n: d.n });
    else if (d.offset >= 7) nextWeek += d.n;
  }
  if (nextWeek) out.push({ label: "Next week", n: nextWeek });
  return out.slice(0, 4);
}

const count = <T extends string>(values: readonly T[]): [T, number][] => {
  const m = new Map<T, number>();
  for (const v of values) m.set(v, (m.get(v) ?? 0) + 1);
  return Array.from(m).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
};

export function planThemes(cards: readonly BankCard[] = CARDS): PlanTheme[] {
  const bank = new Map(count(cards.map((c) => c.mistake.primaryTheme)));
  const keys = new Set([...mastery.keys(), ...bank.keys()]);
  return Array.from(keys, (key) => ({ key, attempts: mastery.get(key)?.attempts ?? 0, ewma: mastery.get(key)?.ewma ?? 0, bankCount: bank.get(key) ?? 0 }));
}

export const LESSON = { slug: "morphy-opera-game", title: "The Opera Game", minutes: 6, idea: "Development beats material" };

export function bankPage(cards: readonly BankCard[] = CARDS, opts: { filter?: (r: BankRow) => boolean; emptyCtas?: BankPage["emptyCtas"] } = {}): BankPage {
  const cap = capOf(cards);
  const days = batches(cards);
  const due = dueQueue(cards);
  const later = cards.filter((c) => c.due > NOW).sort((a, b) => a.due.getTime() - b.due.getTime() || (a.key < b.key ? -1 : 1));
  const all = [...due, ...later].map(bankRow);
  const rows = opts.filter ? all.filter(opts.filter) : all;
  const focus = focusTheme(planThemes(cards)).key;
  const PHASES = { opening: "Opening", middlegame: "Middlegame", endgame: "Endgame" } as const;
  const SOURCES = { own: "My mistakes", missed: "Missed chances" } as const;
  const state = cards.length === 0 ? "empty" : cap.dueShown === 0 ? "caughtup" : "default";
  return {
    serverNow: NOW_ISO,
    state,
    counts: { due: cap.dueShown, dueRaw: cap.dueRaw, all: cards.length, capRemaining: cap.capRemaining, cap: CAP },
    rows,
    facets: {
      theme: count(all.map((r) => r.theme.key)).map(([key, n]) => ({ key, label: themeLabel(key), n })),
      phase: (["opening", "middlegame", "endgame"] as const).map((key) => ({ key, label: PHASES[key], n: all.filter((r) => r.phase === key).length })).filter((f) => f.n > 0),
      source: (["own", "missed"] as const).map((key) => ({ key, label: SOURCES[key], n: all.filter((r) => r.source === key).length })).filter((f) => f.n > 0),
    },
    upcoming: upcoming(days),
    nextBatch: nextBatch(days),
    focusTheme: { key: focus, label: themePluralLabel(focus) },
    emptyCtas: opts.emptyCtas ?? null,
    lesson: state === "caughtup" ? { slug: LESSON.slug, title: LESSON.title, minutes: LESSON.minutes, href: `/learn/lessons/${LESSON.slug}?from=bank` } : null,
    ...(state === "empty" ? {} : { start: { kind: "new" as const, n: cap.dueShown } }),
  };
}

// ── Weakness profile (computed from the graded games against the server's baseline) ───────────────────────────
/** The band the member is compared with misses these patterns less often than the measured one, so the profile ranks them. */
function bandOf(): ReturnType<typeof loadBaseline> {
  const baseline = structuredClone(loadBaseline());
  const scale = (o: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(o)) {
      if ((key === "rc:missedThreat" || key === "pin") && value && typeof value === "object") {
        const t = value as Record<string, unknown>;
        for (const k of ["per100", "loss100", "capped100"]) if (typeof t[k] === "number") t[k] = Math.round((t[k] as number) * 0.15 * 1000) / 1000;
      } else if (value && typeof value === "object") scale(value as Record<string, unknown>);
    }
  };
  scale(baseline as unknown as Record<string, unknown>);
  return baseline;
}

type Metrics = ReturnType<typeof computeWeakness>["metrics"];
type WeaknessOptions = { cards?: readonly BankCard[]; /** Changes the measured rows. */ rows?: (measured: Metrics["rows"]) => Metrics["rows"]; bandSource?: "replay" };

export function weakness(library: readonly LibGame[] = LIBRARY, o: WeaknessOptions = {}): WeaknessPayload {
  const cards = o.cards ?? CARDS;
  const inputs: WeaknessGameInput[] = library.filter((g) => g.status === "done").map((g) => {
    const { raw, result } = graded(g);
    const side = computeSideInputs(
      { startingFen: g.pool.startFen, startPly: g.pool.startPly, moves: g.pool.moves, moveClocksMs: g.timed ? g.pool.clocks : [], initialTimeSeconds: g.timed ? g.pool.initialSec : 0, incrementSeconds: g.pool.incSec } as never,
      { evals: raw.evals, best: raw.best, judgements: result.judgements, lines: result.lines, middlegamePly: result.division.middlegamePly, endgamePly: result.division.endgamePly },
      { color: g.you, result: g.result.toUpperCase() as "WIN" },
    );
    return {
      gameId: g.key,
      color: g.you,
      endedAt: new Date(g.playedAt),
      timeClass: g.timeClass.toUpperCase() as "RAPID",
      mode: g.mode.toUpperCase() as "ONLINE",
      result: g.result.toUpperCase() as "WIN",
      ratingBefore: g.yourRating,
      rated: g.rated || g.source !== "replay",
      source: g.source.toUpperCase() as "REPLAY",
      oppTitle: null,
      ecoCode: g.opening?.eco ?? null,
      accuracy: result.accuracy[g.you],
      phaseAccuracy: result.phaseAccuracy[g.you],
      ...side,
      weaknessInputsV: WEAKNESS_INPUTS_VERSION,
      evalSource: "ENGINE",
    };
  });
  const computedAt = new Date("2026-12-24T16:31:00.000Z");
  const draft = computeWeakness(inputs, bandOf(), { now: computedAt, timeZone: TZ, profile: null, ratingBand: null });
  const inBank = Object.fromEntries(count(cards.flatMap((c) => c.mistake.themes)));
  const examples = new Map<string, BankCard>();
  for (const c of cards) for (const t of c.mistake.themes) if (!examples.has(t)) examples.set(t, c);
  const measured = o.rows ? o.rows(draft.metrics.rows) : draft.metrics.rows;
  const rows = measured.map((r) => ({ ...r, example: exampleOf(examples.get(r.pattern)) ?? r.example }));
  const headline = o.rows && draft.metrics.breakdown ? verifiedHeadline("vs_band", rows, draft.metrics.breakdown) : draft.metrics.headline;
  const { band } = draft.metrics;
  const metrics = { ...draft.metrics, rows, headline, band: band && o.bandSource ? { ...band, source: o.bandSource } : band };
  return buildPayload({
    now: NOW,
    timeZone: TZ,
    snapshot: { weekStart: "2026-12-21", algoVersion: 1, status: draft.status, gamesInScope: draft.gamesInScope, gamesAnalysed: draft.gamesAnalysed, metrics: metrics as typeof draft.metrics, computedAt },
    profile: { weaknessTimeClasses: [], weaknessMonths: 0, puzzleRating: PUZZLE_RATING, weaknessVersion: 4, lastWeaknessSeenVersion: 4 },
    inBank,
    probe: { recompute: null, lastJobFailed: false, activeAnalyzeJobs: 0, games: null, importRun: null, lastAnalysedAt: computedAt } as never,
    isTrialing: false,
    secPerGame: null,
    lanes: 2,
    lessons: {},
  }) as WeaknessPayload;
}
export const WEAKNESS: WeaknessPayload = weakness();

function exampleOf(c: BankCard | undefined): { fen: string; orient: "w" | "b"; mistakeRef: string } | null {
  return c ? { fen: fenOfCard(c), orient: c.game.you, mistakeRef: c.key } : null;
}

// ── Today ──────────────────────────────────────────────────────────────────────────────────────────────────────
export function today(cards: readonly BankCard[] = CARDS, opts: { basis?: "games20" | "new"; planDone?: number; weakness?: WeaknessPayload } = {}): TrainToday {
  const basis = opts.basis ?? "games20";
  /** Bit i = step i is done. */
  const planDone = opts.planDone ?? 0;
  const cap = capOf(cards);
  const queue = dueQueue(cards);
  const themes = basis === "new" ? [] : planThemes(cards);
  const top = basis === "new" ? undefined : (opts.weakness ?? WEAKNESS).top[0];
  const plan = buildDailyPlan({
    now: NOW,
    timeZone: TZ,
    dueShown: cap.dueShown,
    bankQueue: queue.map((c) => ({ key: c.key, game: c.game.ref, playedAt: new Date(c.game.playedAt), opponent: opponentOf(c) })),
    bankTotal: cards.length,
    lastGame: null,
    themes,
    ...(opts.weakness && top ? { weaknessTheme: weaknessMatchTheme(top.pattern) } : {}),
    puzzleRating: basis === "new" ? 1100 : PUZZLE_RATING,
    basis,
    lesson: { ...LESSON, href: `/learn/lessons/${LESSON.slug}?from=plan` },
  });
  const statuses = planStepStatuses(plan.steps.length, planDone);
  const cta = planCta(plan, planDone);
  const week = streakWeek(trainedDays, TODAY);
  return {
    serverNow: NOW_ISO,
    dayKey: TODAY,
    weekdayLabel: weekdayLabel(TODAY),
    plannedMinutes: planMinutes(plan),
    state: "default",
    streak: { ...STREAK, week, aria: streakAria(STREAK.current, week) },
    plan: {
      steps: plan.steps.map((s, i) => ({ kind: s.kind, title: s.title, subtitle: s.subtitle, estMin: Math.max(1, s.estMin), status: must(statuses[i]), href: s.href })),
      done: planDoneCount(planDone, plan.steps.length),
      total: plan.steps.length,
      basis: plan.basis,
      cta: { kind: cta.kind, label: cta.label, href: null },
      footnote: planFootnote(plan.basis, CAP),
    },
    due: {
      shown: cap.dueShown,
      raw: cap.dueRaw,
      capRemaining: cap.capRemaining,
      cap: CAP,
      waitingLine: waitingLine(cap, CAP),
      preview: queue.slice(0, 4).map((c) => {
        const r = bankRow(c);
        return { cardRef: r.cardRef, fen: r.fen, orient: r.orient, lastMove: r.lastMove, themeLabel: r.theme.label, opponent: r.opponent, moveNo: r.moveNo, label: `Due: ${r.theme.label.toLowerCase()} vs ${r.opponent}, move ${r.moveNo}` };
      }),
    },
    nextBatch: nextBatch(batches(cards)),
    allTraining: {
      bank: { due: cap.dueShown, total: cards.length },
      puzzles: { themes: trainedThemes().slice(0, 3) },
      ...(top ? { weakness: { label: top.label, inBank: top.inBank, href: `/train/weakness/${patternSlug(top.pattern)}?from=hub` } } : {}),
    },
    mastery: trainedThemes()
      .flatMap((t) => (t.pct === null ? [] : [{ ...t, pct: t.pct }]))
      .sort((a, b) => b.pct - a.pct)
      .slice(0, 4),
    keepGoing: null,
    puzzleRating: { value: PUZZLE_RATING, provisional: false },
    prefs: { timeZone: TZ, dayStartHour: DAY_START_HOUR, releaseHour: 8 },
    lessons: [
      { legendSlug: "paul-morphy", legendShort: "Morphy", done: 1, total: 3, nextSlug: LESSON.slug },
      { legendSlug: "bobby-fischer", legendShort: "Fischer", done: 0, total: 2, nextSlug: "fischer-game-of-the-century" },
    ],
    openingLines: { due: 1, total: 4, nextDueLabel: "tomorrow at 08:00" },
  };
}

function trainedThemes(): { key: string; label: string; pct: number | null }[] {
  return PICKER_THEMES.flatMap((key) => {
    const m = mastery.get(key);
    return m && m.attempts > 0 ? [{ key, label: themePluralLabel(key), pct: themePct(m) }] : [];
  });
}

export function themeOptions(): ThemeOption[] {
  const focus = focusTheme(planThemes()).key;
  return PICKER_THEMES.map((key, i) => {
    const m = mastery.get(key);
    const recommended = key === focus;
    return { key, label: themePluralLabel(key), group: recommended ? ("recommended" as const) : themeGroup(key), pct: m ? themePct(m) : null, attempts: m?.attempts ?? 0, available: 412 - i * 11, recommended };
  }).sort((a, b) => Number(b.recommended) - Number(a.recommended));
}

// ── Runner items ───────────────────────────────────────────────────────────────────────────────────────────────
export function bankItem(c: BankCard, itemId: string, scheduled = true): TrainItem {
  const m = c.mistake;
  const fen = fenOfCard(c);
  const solution = m.solution.split(" ");
  const kind = m.isPuzzle ? "mistake" : "review_position";
  const input: ExplainInput = { fen, solution, playedUci: m.playedUci, refuteUci: m.refuteUci, cpBest: m.cpBest, mateBest: m.mateBest, theme: m.primaryTheme, kind };
  const texts = explainItem(input);
  const moveNo = m.moveNumber;
  const san = must(c.game.replay.san[c.ply]);
  return {
    itemId,
    kind,
    pass: 1,
    cardRef: c.key,
    puzzleId: null,
    fen,
    setup: [],
    lastMove: lastMoveOf(setupOf(c)) as TrainItem["lastMove"],
    solution: solution.slice(0, 15),
    accept: (m.accept ?? "").split(" ").filter(Boolean).slice(0, 6),
    orient: c.game.you,
    theme: { key: m.primaryTheme, label: themeLabel(m.primaryTheme) },
    rating: null,
    sourceLabel: `vs ${opponentOf(c)} · ${whenOf(c)} · move ${moveNo}`.slice(0, 80),
    context: {
      gameRef: c.game.ref,
      gamePly: c.ply,
      gameLabel: `Your game vs ${opponentOf(c)} · ${whenOf(c)} · move ${moveNo}`.slice(0, 120),
      playedUci: must(c.game.replay.uci[c.ply]),
      playedSan: san,
      judgement: judgement(c),
      costText: (texts.costText ?? `${san} let the advantage go.`).slice(0, 300),
    },
    text: {
      hint: texts.hint,
      stepHints: [texts.hint, ...stepHints({ ...input, solution: solution.slice(0, 15) }).slice(1)].slice(0, 8),
      look: null,
      correct: texts.correct,
      wrongGameMove: texts.wrongGameMove,
      verified: texts.verified,
    },
    preview: scheduled ? previewAll(c.row, NOW, PREFS) : null,
    previewAfterAgain: scheduled ? previewAfterAgain(c.row, NOW, PREFS) : null,
    cardReps: c.row.reps,
    mastery: c.mastery,
  };
}

export function puzzleItem(p: Puzzle, itemId: string): TrainItem {
  const setup = must(p.moves[0]);
  const solution = p.moves.slice(1);
  const fen = must(replayUci(p.fen, [setup]).fens[1]);
  const input: ExplainInput = { fen, solution, theme: p.theme, kind: "puzzle" };
  const texts = explainItem(input);
  const card = { ...newCardRow(NOW), fuzzKey: `p_${p.id}` };
  return {
    itemId,
    kind: "puzzle",
    pass: 1,
    cardRef: null,
    puzzleId: p.id,
    fen: p.fen,
    setup: [setup],
    lastMove: null,
    solution,
    accept: [],
    orient: p.fen.split(" ")[1] === "w" ? "b" : "w",
    theme: { key: p.theme, label: themeLabel(p.theme) },
    rating: p.rating,
    sourceLabel: `Lichess puzzle · ${Math.abs(p.rating - PUZZLE_RATING) <= 150 ? "matched to your rating" : p.rating > PUZZLE_RATING ? "above your rating" : "below your rating"}`,
    context: null,
    text: { hint: texts.hint, stepHints: [texts.hint, ...stepHints(input).slice(1)].slice(0, 8), look: texts.look, correct: texts.correct, wrongGameMove: null, verified: texts.verified },
    preview: previewAll(card, NOW, PREFS),
    previewAfterAgain: previewAfterAgain(card, NOW, PREFS),
    cardReps: null,
    mastery: null,
  };
}

/** `n` puzzles of a theme nearest to the member's rating that were not solved this month. */
export function freshPuzzles(theme: string, n: number, skip = 0): Puzzle[] {
  const seen = new Set(PUZZLE_ATTEMPTS.map((a) => a.puzzle.id));
  return puzzlesOf(theme)
    .filter((p) => !seen.has(p.id))
    .sort((a, b) => Math.abs(a.rating - PUZZLE_RATING) - Math.abs(b.rating - PUZZLE_RATING))
    .slice(skip, skip + n)
    .sort((a, b) => a.rating - b.rating);
}

const TITLES = { daily: "Mistake Bank", bank: "Mistake Bank", puzzles: "Puzzles", weakness: "Weakness drill", practice: "Practice", openings: "Opening lines" } as const;

export function session(kind: SessionPayload["kind"], items: TrainItem[], opts: { key?: string; theme?: string; cards?: readonly BankCard[]; stream?: boolean; empty?: SessionPayload["empty"] } = {}): SessionPayload {
  const labels = items.map((it) => {
    const card = CARDS.find((c) => c.key === it.cardRef);
    return { itemId: it.itemId, label: card ? queueLabel(opponentOf(card), card.mistake.moveNumber, it.theme.label) : `Puzzle ${it.rating ?? ""} · ${it.theme.label}` };
  });
  const puzzle = kind === "puzzles";
  return {
    ref: refOf(`session:${opts.key ?? kind}`),
    kind,
    status: "active",
    theme: opts.theme ? { key: opts.theme, label: themePluralLabel(opts.theme) } : null,
    items,
    resumeIndex: 0,
    queueLabels: labels,
    header: { title: TITLES[kind], solveStreak: puzzle ? 4 : 0, rating: puzzle ? { value: puzzleState.r, rd: puzzleState.rd, vol: puzzleState.vol, provisional: false } : null },
    capRemaining: kind === "bank" || kind === "daily" ? CAP : null,
    countsTowardCap: kind === "bank" || kind === "daily",
    stream: opts.stream ?? false,
    targetCount: opts.stream ? null : items.length || null,
    themes: puzzle ? themeOptions() : null,
    widened: null,
    empty: opts.empty ?? null,
  };
}

export const weaknessTitle = (pattern: string): string => weaknessLabel(pattern);

/** A finished session: what the summary screen shows. */
export function summary(kind: "bank" | "puzzles", items: readonly TrainItem[], results: readonly { grade: GradeKey; hint?: boolean }[], opts: { key?: string; ratingDelta?: number; perfect?: boolean } = {}): SessionSummary {
  const n = items.length;
  const firstTry = results.filter((r) => (r.grade === "good" || r.grade === "easy") && !r.hint).length;
  const perfect = firstTry === n;
  const grades = (["again", "hard", "good", "easy"] as const).map((grade) => {
    const i = results.findIndex((r) => r.grade === grade);
    const preview = (i >= 0 ? items[i] : items[0])?.preview;
    return { grade, n: results.filter((r) => r.grade === grade).length, intervalLabel: preview?.[grade].label ?? "1 day" };
  });
  const themes = count(items.map((i) => i.theme.key)).map(([key, k]) => ({ key, label: themePluralLabel(key), n: k })).slice(0, 8);
  const focus = focusTheme(planThemes()).key;
  return {
    ref: refOf(`session:${opts.key ?? kind}`),
    variant: perfect ? "perfect" : "default",
    kind,
    eyebrow: `${kind === "bank" ? "Mistake Bank" : "Puzzles"} · session complete`,
    title: perfect ? `${n} for ${n}.` : `${n} positions reviewed.`,
    subtitle: perfect ? "Every position solved on the first try." : `${firstTry} on the first try. The others come back sooner.`,
    stats: { solved: results.filter((r) => r.grade !== "again").length, total: n, firstTry, withHint: results.filter((r) => r.hint).length, skipped: 0 },
    grades,
    themes,
    milestone: perfect ? { kind: "perfect", label: "Perfect session" } : null,
    rating: opts.ratingDelta === undefined ? null : { value: PUZZLE_RATING + opts.ratingDelta, delta: opts.ratingDelta },
    next: { puzzles: { href: `/train/puzzles?theme=${focus}&source=summary`, note: `${themePluralLabel(focus)}, matched to your rating` }, lesson: { slug: LESSON.slug, title: LESSON.title, minutes: LESSON.minutes, href: `/learn/lessons/${LESSON.slug}?from=summary` } },
    graded: n,
  };
}

export const TRAINED_DAYS = trainedDays;
export const DUE_NOW = dueCards().length;
export { JOINED, ratingState, NOW_MS };
