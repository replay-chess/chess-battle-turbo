// Reviews from the stored engine arrays, with the server's own grading library, and the review, archive and game
// answers built from them the way apps/web/lib/services/analysis/{review-dto,archive}.ts does.
import { encodeBestTokens, encodeJudgements, judgementKey, moveLabel, moverAt } from "@repo/chess-analysis/codec";
import { comparisonParagraph, legendSummary, lineRows, outcomeLine, summaryLine } from "@repo/chess-analysis/legend/summary";
import { replayUci } from "@repo/chess-analysis/replay";
import { ENGINE_PROFILE, GRADING_VERSION } from "@repo/chess-analysis/version";
import { dayLabel, dayWordInSentence } from "@repo/chess-training/labels";
import type { GameRowDTO } from "@repo/contracts/http/games";
import type { LegendCompareDTO } from "@repo/contracts/http/legend";
import type { ReviewCompleteView, ReviewDTO, ReviewStatusDTO } from "@repo/contracts/http/review";
import { timeLabel } from "@repo/game-core/rules/timeClass";
import { cardsOfGame } from "./bank";
import { graded } from "./grade";
import { LIBRARY, type LibGame } from "./library";
import { ME } from "./people";
import { codeOf, days, isoAt, must, NOW, NOW_MS, refOf, TZ } from "./util";

const round = (v: number | null): number | null => (v === null ? null : Math.round(v));
export const initials = (name: string): string => name.replace(/[^\p{L}\p{N}]/gu, "").slice(0, 2).toUpperCase() || "?";

const MONTH = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: TZ });
/** "Dec 22" (the archive's and the review's date). */
export const dateLabel = (iso: string): string => MONTH.format(new Date(iso));

export function tcOf(g: LibGame): ReviewDTO["game"]["tc"] {
  const tc = g.timed ? { initialSeconds: g.pool.initialSec, incrementSeconds: g.pool.incSec } : null;
  return { label: timeLabel(tc), timeClass: g.timeClass, initialSec: tc?.initialSeconds ?? 0, incSec: tc?.incrementSeconds ?? 0 };
}

const PGN_RESULT = { win: { w: "1-0", b: "0-1" }, loss: { w: "0-1", b: "1-0" }, draw: { w: "1/2-1/2", b: "1/2-1/2" } } as const;
export const pgnResult = (g: LibGame) => PGN_RESULT[g.result][g.you];
const DASH = { "1-0": "1–0", "0-1": "0–1", "1/2-1/2": "½–½" } as const;
const WORD: Record<LibGame["method"], string> = { checkmate: "checkmate", resignation: "resigned", timeout: "on time", stalemate: "stalemate", threefold: "repetition", agreement: "agreed", abandoned: "abandoned" };
export const endLabel = (g: LibGame): string => `${DASH[pgnResult(g)]} ${WORD[g.method]}`;

export function kindOf(g: LibGame): "member" | "bot" | "external" {
  if (g.source !== "replay") return "external";
  return g.opponent.botElo !== null ? "bot" : "member";
}

function playersOf(g: LibGame): ReviewDTO["players"] {
  const you = { name: ME.username, rating: g.yourRating, initials: "KN", kind: "member" as const, isYou: true };
  const opp = { name: g.opponent.name, rating: g.opponent.rating, initials: initials(g.opponent.name), kind: kindOf(g), isYou: false };
  return g.you === "w" ? { w: you, b: opp } : { w: opp, b: you };
}

/** What the member did in the walkthrough, by game: a finished review for most, a half-done one, and untouched ones. */
export type Progress = { results: ("found" | "found_retry" | "revealed" | null)[]; startedAt: string | null; completedAt: string | null };

export function progressOf(g: LibGame): Progress {
  const n = graded(g).content.moments.length;
  const seed = g.replay.uci.length + g.opponent.name.length;
  const none = Array.from({ length: n }, () => null);
  // A game that ends while the app runs (the socket scripts) has not been looked at yet.
  if (g.key === "design" || Date.parse(g.playedAt) >= NOW_MS) return { results: none, startedAt: null, completedAt: null };
  if (g.key === "1200:BLITZ#04") return { results: none.map((_, i) => (i === 0 ? "found" : null)), startedAt: after(g, 40), completedAt: null };
  if (g.source !== "replay" && seed % 3 !== 0) return { results: none, startedAt: null, completedAt: null };
  const kinds = ["found", "found_retry", "revealed"] as const;
  return { results: none.map((_, i) => must(kinds[(seed + i) % 3])), startedAt: after(g, 12), completedAt: after(g, 19) };
}

const after = (g: LibGame, min: number) => new Date(Date.parse(g.playedAt) + min * 60_000).toISOString();

function momentsOf(g: LibGame, p: Progress): NonNullable<ReviewDTO["review"]>["moments"] {
  const { content } = graded(g);
  const cards = cardsOfGame(g);
  return content.moments.map((m, i) => {
    const fen = must(g.replay.fens[m.ply]);
    const line = m.pv.split(" ").slice(0, 8);
    const card = cards.find((c) => c.ply === m.ply);
    const result = p.results[i] ?? null;
    return {
      ply: m.ply,
      moveLabel: moveLabel(m.ply, g.pool.startPly),
      judgement: must(judgementKey(m.judgement)) as "mistake",
      playedUci: m.playedUci,
      playedSan: must(g.replay.san[m.ply]),
      bestUci: m.bestUci,
      bestSan: must(replayUci(fen, [m.bestUci]).san[0]),
      accept: m.accept,
      line: line.join(" "),
      lineSan: replayUci(fen, line).san.join(" "),
      winBefore: m.winBefore,
      winAfter: m.winAfter,
      intent: m.intent,
      ask: m.ask,
      why: m.why,
      plan: m.plan,
      inBank: card !== undefined,
      card: card ? { ref: card.key, dueLabel: dayLabel(card.due, NOW, TZ, { dayStartHour: 4 }) } : null,
      result,
      attempts: result === null ? 0 : result === "found" ? 1 : 2,
    };
  });
}

/** The review of a graded game. */
export function reviewOf(g: LibGame, opts: { shared?: boolean; progress?: Progress } = {}): ReviewDTO {
  const { raw, result, content } = graded(g);
  const n = g.replay.uci.length;
  const p = opts.progress ?? progressOf(g);
  return {
    ...reviewShell(g, "done"),
    analysis: {
      version: GRADING_VERSION,
      engineLabel: ENGINE_PROFILE.engine,
      depthLabel: "depth 18",
      gradedPlies: n,
      totalPlies: n,
      evals: raw.evals,
      best: encodeBestTokens(raw.best.slice(0, n)),
      j: encodeJudgements(result.judgements),
      accuracy: { w: round(result.accuracy.w), b: round(result.accuracy.b) },
      phaseAccuracy: { w: result.phaseAccuracy.w.map((x) => (x < 0 ? -1 : Math.round(x))), b: result.phaseAccuracy.b.map((x) => (x < 0 ? -1 : Math.round(x))) },
      phases: { middlegamePly: result.division.middlegamePly, endgamePly: result.division.endgamePly },
      counts: result.counts,
      failure: null,
      queue: null,
    },
    review: {
      textStatus: "ready",
      textJobQueued: false,
      summary: content.summary,
      coachLine: content.coachLine,
      phaseLine: content.phaseLine,
      headline: content.headline,
      isClean: content.isClean,
      bestPly: content.bestPly,
      bestDecision: content.bestDecision,
      moments: momentsOf(g, p),
      progress: { momentIndex: p.results.filter((r) => r !== null).length, startedAt: p.startedAt, completedAt: p.completedAt },
    },
    share: opts.shared ? shareInfoOf(g) : null,
  };
}

export const SITE = "https://replaychess.example.com";
export const shareCodeOf = (g: LibGame): string => codeOf(`share:${g.key}`);
export function shareInfoOf(g: LibGame): NonNullable<ReviewDTO["share"]> {
  const code = shareCodeOf(g);
  return { code, url: `${SITE}/r/${code}`, imageUrl: "fixture://images/share-card", expiresAt: isoAt(days(29)), showUsername: true };
}

/** The review answer's game part, for any analysis status. */
export function reviewShell(g: LibGame, status: ReviewDTO["status"]): ReviewDTO {
  return {
    v: 1,
    ref: g.ref,
    status,
    game: {
      mode: g.mode,
      source: g.source,
      startFen: g.pool.startFen,
      startPly: g.pool.startPly,
      tc: tcOf(g),
      result: pgnResult(g),
      endLabel: endLabel(g),
      playedAt: g.playedAt,
      playedAtLabel: dateLabel(g.playedAt),
      opening: g.opening,
      legend: g.legend ? { name: g.you === "w" ? g.legend.whiteShort : g.legend.blackShort, compareHref: `/review/${g.ref}/legend` } : null,
    },
    players: playersOf(g),
    you: g.you,
    moves: g.replay.uci.join(" "),
    san: g.replay.san.join(" "),
    clocks: g.timed ? g.pool.clocks.slice(0, g.replay.uci.length).map((c) => Math.max(0, Math.round(c))) : [],
    analysis: null,
    review: null,
    share: null,
  };
}

/** A review that is not done: partly graded, waiting, or failed. The graded part is the real one. */
export function pendingReviewOf(g: LibGame, status: "running" | "queued" | "failed"): ReviewDTO {
  const n = g.replay.uci.length;
  const at = status === "queued" ? 0 : Math.floor(n * (status === "running" ? 0.45 : 0.6));
  const full = graded(g);
  const counts = { w: Array<number>(13).fill(0), b: Array<number>(13).fill(0) };
  for (let i = 0; i < n; i++) {
    const side = counts[moverAt(i, g.replay.startMover)];
    const code = i < at ? (full.result.judgements[i] ?? 0) : 0;
    side[code] = (side[code] ?? 0) + 1;
  }
  return {
    ...reviewShell(g, status),
    analysis: {
      version: GRADING_VERSION,
      engineLabel: ENGINE_PROFILE.engine,
      depthLabel: "depth 18",
      gradedPlies: at,
      totalPlies: n,
      evals: at === 0 ? [] : full.raw.evals.slice(0, at + 1),
      best: encodeBestTokens(full.raw.best.slice(0, at)),
      j: encodeJudgements(full.result.judgements.slice(0, at)),
      accuracy: { w: null, b: null },
      phaseAccuracy: { w: [], b: [] },
      phases: { middlegamePly: null, endgamePly: null },
      counts,
      failure: status === "failed" ? { failedAtPly: at, retryable: true, retryAt: null, code: "engine_failed" } : null,
      queue: status === "queued" ? { position: 2, etaSec: 95 } : null,
    },
  };
}

export function comparisonOf(g: LibGame): NonNullable<ReviewStatusDTO["comparison"]> | null {
  const { facts } = graded(g);
  if (!facts || !g.legend) return null;
  return { status: "ready", compareHref: `/review/${g.ref}/legend`, ...legendSummary({ startFen: g.pool.startFen, facts }, g.ref, g.result) };
}

export function statusOf(g: LibGame): ReviewStatusDTO {
  const { result, content } = graded(g);
  const n = g.replay.uci.length;
  const cards = cardsOfGame(g);
  return {
    v: 1,
    analysis: { status: "done", gradedPlies: n, totalPlies: n, failedAtPly: null, retryable: false, retryAt: null, code: null, etaSec: null },
    review: {
      ready: true,
      accuracy: round(result.accuracy[g.you]),
      momentsCount: content.moments.length,
      isClean: content.isClean,
      coachLine: content.coachLine?.t.slice(0, 160) ?? null,
      coachLineVerified: content.coachLine?.v ?? false,
    },
    comparison: comparisonOf(g),
    bank: cards.length ? { count: cards.length, plies: cards.map((c) => c.ply) } : null,
  };
}

export function pendingStatusOf(g: LibGame, status: ReviewStatusDTO["analysis"]["status"], gradedPlies = 0): ReviewStatusDTO {
  const failed = status === "failed";
  return {
    v: 1,
    analysis: {
      status,
      gradedPlies,
      totalPlies: g.replay.uci.length,
      failedAtPly: failed ? gradedPlies : null,
      retryable: failed,
      retryAt: null,
      code: failed ? "engine_failed" : null,
      etaSec: status === "queued" ? 95 : status === "running" ? 40 : null,
    },
    review: { ready: false, accuracy: null, momentsCount: 0, isClean: false, coachLine: null, coachLineVerified: false },
    comparison: null,
    bank: null,
  };
}

export function completeViewOf(g: LibGame, p: Progress = progressOf(g)): ReviewCompleteView {
  const { result, content } = graded(g);
  const moments = momentsOf(g, p);
  const label = must(endLabel(g).split(" ")[0]);
  const cards = cardsOfGame(g).filter((c) => moments.some((m) => m.ply === c.ply));
  const first = cards.reduce<(typeof cards)[number] | null>((a, b) => (a === null || b.due < a.due ? b : a), null);
  const standouts: ReviewCompleteView["standouts"] = [];
  if (content.isClean) {
    g.replay.san.forEach((san, i) => {
      if (moverAt(i, g.replay.startMover) !== g.you || standouts.length === 3) return;
      const key = judgementKey(result.judgements[i] ?? 0);
      const mate = san.endsWith("#");
      if (key !== "brilliant" && key !== "great" && !mate) return;
      const at = moveLabel(i, g.pool.startPly);
      standouts.push({ ply: i, moveLabel: at, fenAfter: must(g.replay.fens[i + 1]), san, judgement: (key ?? "best") as "best", caption: mate ? `${at}${san} finished the game.` : key === "brilliant" ? `${at}${san} was a brilliant move.` : `${at}${san} was the only good move.` });
    });
  }
  return {
    v: 1,
    ref: g.ref,
    header: { eyebrow: `Review · vs ${g.opponent.name} · ${label}`, opponentName: g.opponent.name, resultLabel: label },
    accuracy: round(result.accuracy[g.you]),
    moments: moments.map((m) => ({ ply: m.ply, moveLabel: m.moveLabel, fenAfter: must(g.replay.fens[m.ply + 1]), playedSan: m.playedSan, bestSan: m.bestSan, judgement: m.judgement, why0: m.why[0]?.t ?? null, result: m.result, inBank: m.inBank })),
    found: moments.filter((m) => m.result === "found" || m.result === "found_retry").length,
    reviewed: moments.filter((m) => m.result !== null).length,
    isClean: content.isClean,
    bestDecision: content.bestDecision,
    brilliant: result.counts[g.you][1] ?? 0,
    standouts,
    bestThisMonth: g.key === "opera",
    partial: p.completedAt === null,
    shareEnabled: true,
    added: Math.min(3, cards.length),
    nextDueAt: first?.due.toISOString() ?? null,
    nextDueLabel: first ? dayWordInSentence(dayLabel(first.due, NOW, TZ, { long: true, dayStartHour: 4 })) : null,
    drillHref: first ? `/train/bank/session?game=${g.ref}` : null,
  };
}

/** The archive row. */
export function rowOf(g: LibGame): GameRowDTO {
  const done = g.status === "done";
  const r = done ? graded(g) : null;
  return {
    ref: g.ref,
    color: g.you,
    result: g.result,
    opponent: { name: g.opponent.name, rating: g.opponent.rating, kind: kindOf(g), ...(kindOf(g) === "member" && g.opponent.rating !== null ? { provisional: false } : {}) },
    headline: r?.content.headline ?? null,
    opening: g.opening,
    positionTitle: g.legend?.title ?? null,
    tc: { label: tcOf(g).label, timeClass: g.timeClass },
    playedAt: g.playedAt,
    playedAtLabel: dateLabel(g.playedAt),
    ratingDelta: g.rating ? g.rating.after - g.rating.before : null,
    source: g.source,
    finalFen: must(g.replay.fens[g.replay.fens.length - 1]),
    analysisStatus: g.status,
    momentsCount: r?.content.moments.length ?? 0,
    accuracy: r ? round(r.result.accuracy[g.you]) : null,
    hasComparison: g.legend !== null && done,
  };
}

/** The "You against the legend" page. */
export function legendCompareOf(g: LibGame): LegendCompareDTO {
  const { facts, legendLine } = graded(g);
  const f = must(facts, `legend facts of ${g.key}`);
  const l = must(g.legend);
  const ctx = { startFen: g.pool.startFen, facts: f };
  const name = f.historicalName;
  const split = f.divergencePly;
  const userUci = split === null ? null : must(g.replay.uci[split]);
  const legendUci = split === null ? null : must(legendLine?.uci[split]);
  return {
    v: 1,
    ref: g.ref,
    status: "ready",
    attempts: 1,
    analysisStatus: "done",
    legend: { name, fullName: g.you === "w" ? l.white : l.black, year: l.year, title: l.title, positionRef: refOf(`position:${l.slug}`) },
    you: g.you,
    players: playersOf(g),
    startFen: g.pool.startFen,
    startPly: g.pool.startPly,
    matched: f.matchedPlies,
    compared: f.comparedPlies,
    divergence:
      split === null || !f.divergenceBy || !userUci || !legendUci
        ? null
        : { ply: split, moveLabel: moveLabel(split, g.pool.startPly), by: f.divergenceBy, userUci, userSan: must(f.userSan), legendUci, legendSan: must(f.legendSan), fenBefore: must(g.replay.fens[split]) },
    evalAtDivergence: f.evalAtDivergence ?? null,
    legendResult: f.legendResult,
    legendTotalMoves: f.legendTotalMoves,
    userResult: g.result,
    summaryLine: summaryLine(f),
    paragraph: comparisonParagraph(f, { opponentLabel: "The engine", opponentHistoricalName: g.you === "w" ? l.blackShort : l.whiteShort }),
    outcomeLine: outcomeLine(f, g.result),
    yourLine: { uci: f.userLineUci, rows: lineRows(ctx, "yours") },
    legendLine: { uci: f.legendLineUci, rows: lineRows(ctx, "legend") },
    practice: { ply: split ?? 0, href: `/practice?game=${g.ref}&ply=${split ?? 0}`, botElo: g.opponent.botElo ?? 1400 },
    hasExplanation: false,
    explanation: null,
    audioUrl: null,
    updatedAt: after(g, 6),
  };
}

export const DONE: readonly LibGame[] = LIBRARY.filter((g) => g.status === "done");
