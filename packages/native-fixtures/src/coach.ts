// The coach: contexts, threads and the scripted answer streams (README section 5). The views are the server's own
// `buildPlyView` on the graded games of the library; the answers about the main game are the four checked answers of
// the coach fixtures in @repo/chess-analysis.

import { G01 } from "@repo/chess-analysis/fixtures/coach";
import { buildPlyView, defaultPly } from "@repo/chess-analysis/coach/ply-view";
import { generalSuggestions } from "@repo/chess-analysis/coach/suggest";
import { encodeMove } from "@repo/chess-analysis/codec";
import type { Annotation, CoachContext, CoachMessageView, CoachQuota, CoachSentence, CoachStreamEvent, CoachSuggestions, PlyView } from "@repo/contracts/http/coach";
import { COACH_LIMITS, COACH_QUESTION_MAX_CHARS } from "@repo/contracts/limits";
import { graded } from "./grade";
import { HERO, LIBRARY, type LibGame } from "./library";
import { ME } from "./people";
import { pgnResult } from "./review";
import type { SseBody } from "./writer";
import { days, hours, isoAt, minutes, must, refOf } from "./util";

// ── Position views ─────────────────────────────────────────────────────────────────────────────────────────────
const codes = (ucis: readonly string[] | readonly number[]): number[] => ucis.map((u) => (typeof u === "number" ? u : encodeMove(u)));

function gameInput(g: LibGame) {
  const { raw, result, content } = graded(g);
  return {
    startFen: g.pool.startFen,
    startPly: g.pool.startPly,
    moves: g.pool.moves,
    evals: raw.evals,
    best: codes(raw.best),
    judgements: result.judgements,
    lines: result.lines,
    userColor: g.you,
    result: g.result,
    endMethod: g.method.toUpperCase(),
    timeClass: g.timeClass.toUpperCase(),
    opening: g.opening,
    userRating: g.yourRating,
    moments: content.moments.map((m) => ({ ply: m.ply })),
    bestPly: content.bestPly ?? null,
    division: result.division,
  };
}

export function plyView(g: LibGame, opts: { ply?: number; explain?: boolean; explained?: readonly number[] } = {}): PlyView {
  const input = gameInput(g);
  return buildPlyView({ ...input, ply: opts.ply ?? defaultPly(input), explain: opts.explain ?? false, opponentName: g.opponent.name, explainedPlies: opts.explained ?? input.moments.map((m) => m.ply) }) as PlyView;
}
export const momentPlies = (g: LibGame): number[] => graded(g).content.moments.map((m) => m.ply);

export const generalChips = (): CoachSuggestions["suggestions"] => generalSuggestions({ lastResult: HERO.result, hasWeakness: true, lastOpening: HERO.opening?.name ?? null, bestMoveThisWeek: false });

export function generalView(): PlyView {
  const view = plyView(HERO, { ply: momentPlies(HERO)[0] });
  return { ...view, explain: null, starter: null, suggestions: generalChips() };
}

// ── Fair use ───────────────────────────────────────────────────────────────────────────────────────────────────
export type QuotaName = "ok" | "low" | "day" | "month" | "trial";
/** The member's next local midnight (Europe/London, UTC in winter). */
const MIDNIGHT = "2026-12-25T00:00:00.000Z";
export function quota(kind: QuotaName = "ok"): CoachQuota {
  const m = COACH_LIMITS.member;
  switch (kind) {
    case "ok":
      return { state: "ok", scope: null, period: "month", remainingToday: m.perDay - 4, remainingPeriod: m.perMonth - 37, resetsAt: MIDNIGHT, label: "ENGINE-CHECKED ANSWERS" };
    case "low":
      return { state: "low", scope: "day", period: "month", remainingToday: 3, remainingPeriod: m.perMonth - 60, resetsAt: MIDNIGHT, label: "3 LEFT TODAY" };
    case "day":
      return { state: "reached", scope: "day", period: "month", remainingToday: 0, remainingPeriod: m.perMonth - 63, resetsAt: MIDNIGHT, label: "FAIR-USE PAUSE" };
    case "month":
      return { state: "reached", scope: "month", period: "month", remainingToday: 0, remainingPeriod: 0, resetsAt: "2027-01-01T00:00:00.000Z", label: "FAIR-USE PAUSE" };
    case "trial":
      return { state: "ok", scope: null, period: "trial", remainingToday: COACH_LIMITS.trial.perDay - 2, remainingPeriod: COACH_LIMITS.trial.perTrial - 2, resetsAt: MIDNIGHT, label: "ENGINE-CHECKED ANSWERS" };
  }
}

// ── Messages ───────────────────────────────────────────────────────────────────────────────────────────────────
type AnswerKey = "why_marked" | "plan" | "legend_style" | "what_if";
const answerOf = (key: AnswerKey) => must(G01.answers.find((a) => a.key === key));
const SAN = /\b(?:O-O(?:-O)?|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8])[+#]?/g;

function checksOf(text: string): NonNullable<CoachSentence["c"]> {
  const out: NonNullable<CoachSentence["c"]> = [];
  for (const [san] of text.matchAll(SAN)) {
    if (out.some((c) => c.san === san)) continue;
    out.push({ san, source: san === "Nd5" ? "whatif" : san === "Qd2" || san === "Bg3" ? "game" : "engine" });
  }
  return out.slice(0, 12);
}
const sentence = (t: string): CoachSentence => ({ t, v: true, c: checksOf(t) });

const heroLine = must(plyView(HERO, { ply: G01.askedPly }).engineLine);

export function annotationOf(key: AnswerKey): Annotation {
  if (key === "what_if")
    return { arrows: [{ from: "c3", to: "d5", tone: "neutral" }, { from: "f6", to: "d5", tone: "bad" }], squares: ["d5"], line: { fen: heroLine.fen, san: ["Nd5", "Nxd5"], uci: ["c3d5", "f6d5"] } };
  return { arrows: [{ from: "f1", to: "f5", tone: "pv-1" }], squares: ["f5"], line: { fen: heroLine.fen, san: heroLine.san, uci: heroLine.uci } };
}

export const HERO_THREAD = refOf("thread:hero");
export const GENERAL_THREAD = refOf("thread:general");
export const messageRef = (name: string): string => refOf(`message:${name}`);

type Pair = { name: string; kind: CoachMessageView["kind"]; ply: number | null; question: string; sentences: string[]; annotations: Annotation | null; at: string; rating?: "up" | "down" };
function pair(p: Pair): CoachMessageView[] {
  const base = { kind: p.kind, status: "complete" as const, ply: p.ply, fallback: null };
  return [
    { ref: messageRef(`${p.name}:q`), role: "user", ...base, text: p.question, sentences: [], verified: false, annotations: null, rating: null, createdAt: p.at },
    { ref: messageRef(`${p.name}:a`), role: "coach", ...base, text: null, sentences: p.sentences.map(sentence), verified: true, annotations: p.annotations, rating: p.rating ?? null, createdAt: new Date(Date.parse(p.at) + 4_000).toISOString() },
  ];
}
const heroPair = (key: AnswerKey, minutesAgo: number, rating?: "up"): CoachMessageView[] => {
  const a = answerOf(key);
  return pair({ name: `hero:${key}`, kind: a.kind === "whatif" ? "whatif" : "chip", ply: G01.askedPly, question: a.question, sentences: a.sentences, annotations: annotationOf(key), at: isoAt(-minutes(minutesAgo)), rating });
};
export const heroMessages = (): CoachMessageView[] => [...heroPair("why_marked", 96, "up"), ...heroPair("plan", 94)];

const generalPairs: Pair[] = [
  { name: "general:last", kind: "chip", ply: null, question: "Why did I lose my last game?", sentences: ["Against tal_fan_77 you missed one move.", "On move 19 Black’s bishop on f5 had no defender, and Rxf5 was winning a piece.", "You played Qd2, and two moves later Bxc6 gave a bishop for a pawn."], annotations: annotationOf("why_marked"), at: isoAt(-hours(1)) },
  { name: "general:study", kind: "chip", ply: null, question: "What should I study this week?", sentences: ["Start with the positions you have due today: they come from your own games.", "Then do ten puzzles on threats.", "Missed threats in the middlegame cost you more points than anything else."], annotations: null, at: isoAt(-days(2) + hours(1)), rating: "up" },
];
export const generalMessages = (): CoachMessageView[] => [...generalPairs].reverse().flatMap(pair);

/** Older messages of the general thread, for the "load earlier" page. */
export function olderMessages(): CoachMessageView[] {
  const older: Pair[] = [
    { name: "general:italian", kind: "chip", ply: null, question: "Explain the Italian Game", sentences: ["White puts the bishop on c4, where it looks at f7.", "Castle early, then choose: c3 and d4 for the centre, or d3 for a slow game."], annotations: null, at: isoAt(-days(6)) },
    { name: "general:typed", kind: "typed", ply: null, question: "Is it bad to trade queens when I am a pawn up?", sentences: ["No, it is usually good.", "With fewer pieces on the board an extra pawn is closer to becoming a queen.", "Keep some pawns on, and avoid opposite-coloured bishops."], annotations: null, at: isoAt(-days(9)) },
  ];
  return [...older].reverse().flatMap(pair);
}

// ── Contexts ───────────────────────────────────────────────────────────────────────────────────────────────────
const latest = (): NonNullable<CoachContext["latestGame"]> => ({ opponentName: HERO.opponent.name, userName: ME.username, userRating: HERO.yourRating, opponentRating: HERO.opponent.rating, userRatingLabel: String(HERO.yourRating), opponentRatingLabel: String(HERO.opponent.rating), userColor: HERO.you });

export function gameContext(g: LibGame, opts: { ply?: number; explain?: boolean; messages?: CoachMessageView[]; quota?: CoachQuota } = {}): CoachContext {
  const messages = opts.messages ?? (g === HERO ? heroMessages() : []);
  const total = g.pool.moves.length;
  return {
    scope: "game",
    thread: messages.length ? { ref: g === HERO ? HERO_THREAD : refOf(`thread:${g.key}`), title: `Your game vs ${g.opponent.name}`.slice(0, 120) } : null,
    messages,
    nextCursor: null,
    game: {
      ref: g.ref,
      opponentName: g.opponent.name,
      userName: ME.username,
      userRating: g.yourRating,
      opponentRating: g.opponent.rating,
      ...(g.yourRating === null ? {} : { userRatingLabel: String(g.yourRating) }),
      ...(g.opponent.rating === null ? {} : { opponentRatingLabel: String(g.opponent.rating) }),
      userColor: g.you,
      result: pgnResult(g),
      openingName: g.opening?.name ?? null,
    },
    analysis: { status: "done", gradedPlies: total, totalPlies: total },
    quota: opts.quota ?? quota(),
    limits: { questionMaxChars: COACH_QUESTION_MAX_CHARS },
    plyView: plyView(g, { ply: opts.ply, explain: opts.explain }),
  };
}

/** A game whose review is still being made: the coach cannot answer yet. */
export function pendingContext(g: LibGame, gradedPlies: number): CoachContext {
  const total = g.pool.moves.length;
  return {
    scope: "game",
    thread: null,
    messages: [],
    nextCursor: null,
    game: { ref: g.ref, opponentName: g.opponent.name, userName: ME.username, userRating: g.yourRating, opponentRating: g.opponent.rating, userColor: g.you, result: pgnResult(g), openingName: g.opening?.name ?? null },
    analysis: { status: g.status === "failed" ? "failed" : g.status === "running" || g.status === "queued" ? "running" : "none", gradedPlies, totalPlies: total },
    quota: quota(),
    limits: { questionMaxChars: COACH_QUESTION_MAX_CHARS },
  };
}

export function generalContext(over: Partial<CoachContext> = {}): CoachContext {
  const messages = generalMessages();
  return {
    scope: "general",
    thread: { ref: GENERAL_THREAD, title: "About your recent games" },
    messages,
    nextCursor: "b2xkZXI",
    game: null,
    latestGame: latest(),
    analysis: { status: "done", gradedPlies: HERO.pool.moves.length, totalPlies: HERO.pool.moves.length },
    quota: quota(),
    limits: { questionMaxChars: COACH_QUESTION_MAX_CHARS },
    plyView: generalView(),
    ...over,
  };
}
export const emptyGeneral = (): CoachContext => ({ ...generalContext(), thread: null, messages: [], nextCursor: null, latestGame: null, analysis: { status: "none", gradedPlies: 0, totalPlies: 0 }, plyView: undefined });

// ── Streams ────────────────────────────────────────────────────────────────────────────────────────────────────
/** Milliseconds after the previous event. */
const PACE: Record<CoachStreamEvent["event"], number> = { meta: 180, status: 60, sentence: 620, annotation: 120, retract: 700, fallback: 900, quota: 40, done: 20, error: 800 };

export function stream(frames: readonly CoachStreamEvent[], end: SseBody["end"] = "close"): SseBody {
  return { events: frames.map((f, i) => ({ afterMs: PACE[f.event], id: String(i), event: f.event, data: f.data })), end };
}

const metaFrame = (name: string, model: "llm" | "stored" | "template" = "llm", threadRef = HERO_THREAD): CoachStreamEvent => ({ event: "meta", data: { threadRef, userMessageRef: messageRef(`${name}:q`), coachMessageRef: messageRef(`${name}:a`), model, replay: false } });
const thinking: CoachStreamEvent = { event: "status", data: { phase: "thinking" } };
const writing: CoachStreamEvent = { event: "status", data: { phase: "writing" } };
const sentencesOf = (texts: readonly string[], from = 0): CoachStreamEvent[] => texts.slice(from).map((text, k) => ({ event: "sentence", data: { i: from + k, text, verified: true, checks: checksOf(text) } }));
const quotaFrame = (q: CoachQuota = { ...quota(), remainingToday: quota().remainingToday - 1, remainingPeriod: quota().remainingPeriod - 1 }): CoachStreamEvent => ({ event: "quota", data: q });
const done = (over: { verified?: boolean; counted?: boolean; truncated?: boolean; stopped?: boolean } = {}): CoachStreamEvent => ({ event: "done", data: { verified: true, counted: true, truncated: false, stopped: false, ...over } });

/** A full answer: sentences, the board annotation, the new quota, done. */
export function answerStream(key: AnswerKey, name = `new:${key}`): SseBody {
  const a = answerOf(key);
  const start: CoachStreamEvent[] = key === "what_if" ? [{ event: "status", data: { phase: "engine", label: "Checking Nd5 with the engine" } }, writing] : [thinking, writing];
  return stream([metaFrame(name), ...start, ...sentencesOf(a.sentences), { event: "annotation", data: { ...annotationOf(key), i: a.sentences.length - 1 } }, quotaFrame(), done()]);
}

/** Two sentences, the second one is taken back, then the checked rest. */
export function retractionStream(): SseBody {
  const a = answerOf("why_marked");
  const wrong: CoachStreamEvent = { event: "sentence", data: { i: 1, text: "After Bg3 Black threatens your knight on d3, so there was no time.", verified: true, checks: [{ san: "Bg3", source: "game" }] } };
  return stream([metaFrame("new:retraction"), thinking, writing, ...sentencesOf(a.sentences).slice(0, 1), wrong, { event: "retract", data: { fromIndex: 1, reason: "unverified" } }, { event: "status", data: { phase: "rechecking" } }, ...sentencesOf(a.sentences, 1), { event: "annotation", data: { ...annotationOf("why_marked"), i: a.sentences.length - 1 } }, quotaFrame(), done()]);
}

/** Two sentences, then the server's error event. The question can be sent again. */
export const errorStream = (): SseBody => stream([metaFrame("new:error"), thinking, writing, ...sentencesOf(answerOf("why_marked").sentences).slice(0, 2), { event: "error", data: { code: "upstream_timeout", retryable: true } }]);

/** Two sentences, then the connection drops: no `done`, no `error`. */
export const cutStream = (): SseBody => stream([metaFrame("new:cut"), thinking, writing, ...sentencesOf(answerOf("plan").sentences).slice(0, 2)], "cut");

/** The answer did not pass the checks: the engine's line instead. */
export function fallbackStream(): SseBody {
  return stream([metaFrame("new:fallback"), thinking, { event: "status", data: { phase: "rechecking" } }, { event: "fallback", data: { reason: "unverified", text: "I’m not certain about this one. Here is the engine’s best line instead. Its explanation didn’t pass our checks.", engineLine: heroLine } }, quotaFrame(quota()), done({ verified: false, counted: false })]);
}

/** The last answer of the day: the quota event closes the composer. */
export const lastAnswerStream = (): SseBody => stream([metaFrame("new:last"), thinking, writing, ...sentencesOf(answerOf("plan").sentences), quotaFrame(quota("day")), done()]);

export function answerMessage(key: AnswerKey, name = `new:${key}`): CoachMessageView {
  const a = answerOf(key);
  return must(pair({ name, kind: a.kind === "whatif" ? "whatif" : "chip", ply: G01.askedPly, question: a.question, sentences: a.sentences, annotations: annotationOf(key), at: isoAt(-10_000) })[1]);
}

export const COACHABLE: readonly LibGame[] = LIBRARY.filter((g) => g.status === "done");
