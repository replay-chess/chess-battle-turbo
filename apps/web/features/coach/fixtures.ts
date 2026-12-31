// Coach fixtures (phase-07 plan §4.9, §12.4): the design game G-01 (`@repo/chess-analysis/fixtures/coach`, built from
// V3ReviewSummary through the P3 grader) shaped as the coach's API payloads: the per-ply view, contexts with every
// fair-use state, thread history, and scripted SSE frame sequences for every answer path. For the `/dev/ui/coach`
// demo route (design states, no network) and unit tests of pure functions only: every user-visible state is also
// reached from Postgres rows in the integration and e2e suites.
//
// Everything is deterministic from `now` (default FIXTURE_NOW). Refs are fixed cuids. The fallback copy mirrors §4.2.8
// (the server renders the real one in WEB/lib/coach/copy.ts). Contract types are imported as types only.
import { engineLineText } from "@repo/chess-analysis/coach/engine-line";
import { buildPlyView } from "@repo/chess-analysis/coach/ply-view";
import { generalSuggestions } from "@repo/chess-analysis/coach/suggest";
import { G01 } from "@repo/chess-analysis/fixtures/coach";
import type {
  Annotation,
  CoachContext,
  CoachFallbackView,
  CoachMessageView,
  CoachQuota,
  CoachScope,
  CoachStreamEvent,
  EngineLine,
  FallbackReason,
  PlyView,
} from "@repo/contracts/http/coach";
import type { SubscriptionReason } from "@repo/contracts/http/codes";
import { COACH_LIMITS, COACH_QUESTION_MAX_CHARS } from "@repo/contracts/limits";

/** 2026-11-18 10:00 UTC (15:30 in Asia/Kolkata, the persona's zone). */
export const FIXTURE_NOW = Date.parse("2026-11-18T10:00:00.000Z");

export const G01_GAME_REF = "cm7coachfixturegame00000001";
export const G01_THREAD_REF = "cm7coachfixturethread000001";
export const G01_GENERAL_THREAD_REF = "cm7coachfixturethread000002";
export const G01_OPPONENT = G01.opponentName;
export const G01_ASKED_PLY = G01.askedPly;

/** A fixed ref for the n-th fixture message (`c` + 26 characters, the contract's Ref). */
export function fixtureRef(n: number): string {
  return `cm7coachfixturemsg${String(n).padStart(8, "0")}`;
}

// ── Per-ply view ────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * G-01's `PlyView` at a ply (default 36: after 18…Bg3, before 19.Qd2, the board's position). `legend` adds the
 * `coach-legend-chip` suggestion ("What would Tal play?") as the boards show it.
 */
export function g01PlyView(opts: { ply?: number; explain?: boolean; legend?: boolean; explained?: boolean } = {}): PlyView {
  const ply = opts.ply ?? G01.askedPly;
  const view = buildPlyView({
    ...G01.game,
    ply,
    explain: opts.explain ?? true,
    opponentName: G01.opponentName,
    explainedPlies: opts.explained ? [ply] : [],
    legendName: opts.legend ? "Tal" : null,
  });
  return view as PlyView;
}

/** The general thread's board: the latest game's first key moment, read-only to start (§4.3). */
export function generalPlyView(): PlyView {
  const view = g01PlyView({ ply: G01.game.moments[0]?.ply ?? G01.askedPly, explain: false });
  const suggestions = generalSuggestions({
    lastResult: G01.game.result,
    hasWeakness: false, // P6 is not in this base: the "study this week" chip stays hidden (§2.3 fallback)
    lastOpening: G01.game.opening?.name ?? null,
    bestMoveThisWeek: false,
  });
  return { ...view, explain: null, starter: null, suggestions };
}

export const G01_ENGINE_LINE: EngineLine = g01PlyView().engineLine!;

// ── Answers ─────────────────────────────────────────────────────────────────────────────────────────────────────
export type G01AnswerKey = "why_marked" | "plan" | "legend_style" | "what_if";

export function g01Answer(key: G01AnswerKey) {
  const answer = G01.answers.find((a) => a.key === key);
  if (!answer) throw new Error(`G-01 has no ${key} answer`);
  return answer;
}

/** What "Show on board" draws for each answer: the move the answer is about, the loose piece's square. */
export function g01Annotation(key: G01AnswerKey): Annotation {
  if (key === "what_if") {
    return {
      arrows: [
        { from: "c3", to: "d5", tone: "neutral" },
        { from: "f6", to: "d5", tone: "bad" },
      ],
      squares: ["d5"],
      line: { fen: G01_ENGINE_LINE.fen, san: ["Nd5", "Nxd5"], uci: ["c3d5", "f6d5"] },
    };
  }
  return {
    arrows: [{ from: "f1", to: "f5", tone: "pv-1" }],
    squares: ["f5"],
    line: { fen: G01_ENGINE_LINE.fen, san: G01_ENGINE_LINE.san, uci: G01_ENGINE_LINE.uci },
  };
}

// ── Fair use ────────────────────────────────────────────────────────────────────────────────────────────────────
/** The demo's `quota=` values (§4.9) plus the two non-capped states. */
export const QUOTA_FIXTURES = ["ok", "low", "day", "month", "trial", "trial_day", "cost"] as const;
export type QuotaFixture = (typeof QUOTA_FIXTURES)[number];

/** Next local midnight in Asia/Kolkata (UTC+5:30, no DST) as a UTC instant. */
function nextKolkataMidnight(now: number): string {
  const offset = 330 * 60_000;
  const local = new Date(now + offset);
  const midnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + 1) - offset;
  return new Date(midnight).toISOString();
}

function nextKolkataMonth(now: number): string {
  const offset = 330 * 60_000;
  const local = new Date(now + offset);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 1) - offset).toISOString();
}

export function fixtureQuota(kind: QuotaFixture, now = FIXTURE_NOW): CoachQuota {
  const m = COACH_LIMITS.member;
  const t = COACH_LIMITS.trial;
  const trialEndsAt = new Date(now + 3 * 86_400_000).toISOString();
  switch (kind) {
    case "ok":
      return { state: "ok", scope: null, period: "month", remainingToday: m.perDay - 3, remainingPeriod: m.perMonth - 19, resetsAt: nextKolkataMidnight(now), label: "ENGINE-CHECKED ANSWERS" };
    case "low":
      return { state: "low", scope: "day", period: "month", remainingToday: 3, remainingPeriod: m.perMonth - 46, resetsAt: nextKolkataMidnight(now), label: "3 LEFT TODAY" };
    case "day":
      return { state: "reached", scope: "day", period: "month", remainingToday: 0, remainingPeriod: m.perMonth - 61, resetsAt: nextKolkataMidnight(now), label: "FAIR-USE PAUSE" };
    case "month":
      return { state: "reached", scope: "month", period: "month", remainingToday: 0, remainingPeriod: 0, resetsAt: nextKolkataMonth(now), label: "FAIR-USE PAUSE" };
    case "cost":
      return { state: "reached", scope: "cost", period: "month", remainingToday: 0, remainingPeriod: 0, resetsAt: nextKolkataMonth(now), label: "FAIR-USE PAUSE" };
    case "trial":
      return { state: "reached", scope: "trial", period: "trial", remainingToday: 0, remainingPeriod: 0, resetsAt: trialEndsAt, label: "FAIR-USE PAUSE" };
    case "trial_day":
      return { state: "reached", scope: "day", period: "trial", remainingToday: 0, remainingPeriod: t.perTrial - 2 * t.perDay, resetsAt: nextKolkataMidnight(now), label: "FAIR-USE PAUSE" };
  }
}

// ── Fallbacks (§4.2.8) ──────────────────────────────────────────────────────────────────────────────────────────
const FALLBACK_REASON_LINE: Record<FallbackReason, string> = {
  upstream: "The coach is offline right now, so this answer isn’t verified.",
  timeout: "The coach took too long to answer, so this answer isn’t verified.",
  unverified: "Its explanation didn’t pass our checks, so we’re showing the engine instead.",
  engine_unavailable: "The engine couldn’t check Nd5 just now. Try again in a minute.",
  refusal: "I can’t help with that one. Here is the engine’s line for this position.",
  paused: "The coach is taking a short break.",
};

/**
 * The server's `fallbackText` layout (lib/coach/copy.ts) on G-01: the stored best line of the asked position, then
 * the reason line. `engine_unavailable` keeps the stored line too (owner test T6: the what-if cannot be checked, the
 * position's own line still shows).
 */
export function fixtureFallback(reason: FallbackReason): CoachFallbackView {
  const line = G01_ENGINE_LINE;
  const first = `I’m not certain about this one. Here is the engine’s best line instead: ${engineLineText(line)}.`;
  return { reason, text: `${first} ${FALLBACK_REASON_LINE[reason]}`, engineLine: line };
}

// ── Thread history ──────────────────────────────────────────────────────────────────────────────────────────────
const HISTORY_ORDER: G01AnswerKey[] = ["why_marked", "plan", "what_if", "legend_style"];

/** `exchanges` question/answer pairs from the G-01 answers, oldest first, one minute apart, ending 10 minutes ago. */
export function fixtureMessages(exchanges: number, now = FIXTURE_NOW): CoachMessageView[] {
  const out: CoachMessageView[] = [];
  for (let k = 0; k < exchanges; k++) {
    const key = HISTORY_ORDER[k % HISTORY_ORDER.length]!;
    const answer = g01Answer(key);
    const at = now - 10 * 60_000 - (exchanges - k) * 60_000;
    const kind = answer.kind === "whatif" ? "whatif" : "chip";
    out.push({
      ref: fixtureRef(2 * k + 1),
      role: "user",
      kind,
      status: "complete",
      ply: G01.askedPly,
      text: answer.question,
      sentences: [],
      verified: false,
      fallback: null,
      annotations: null,
      rating: null,
      createdAt: new Date(at).toISOString(),
    });
    out.push({
      ref: fixtureRef(2 * k + 2),
      role: "coach",
      kind,
      status: "complete",
      ply: G01.askedPly,
      text: null,
      sentences: answer.sentences.map((t) => ({ t, v: true, c: checksOf(t) })),
      verified: true,
      fallback: null,
      annotations: g01Annotation(key),
      rating: null,
      createdAt: new Date(at + 4_000).toISOString(),
    });
  }
  return out;
}

// ── Contexts ────────────────────────────────────────────────────────────────────────────────────────────────────
export type ContextFixtureOptions = {
  scope?: CoachScope;
  /** Question/answer pairs already in the thread (§4.9 `history=0|3`). */
  history?: number;
  quota?: QuotaFixture;
  analysis?: "done" | "running" | "failed";
  /** Long names, the longest question, the most sentences (§4.9 `stress=1`). */
  stress?: boolean;
  now?: number;
};

export function fixtureContext(opts: ContextFixtureOptions = {}): CoachContext {
  const scope = opts.scope ?? "game";
  const now = opts.now ?? FIXTURE_NOW;
  const history = opts.history ?? 0;
  let messages = fixtureMessages(history, now);
  if (opts.stress) messages = stressMessages(messages);
  const total = G01.game.moves.length;
  const analysis = opts.analysis ?? "done";
  return {
    scope,
    thread: history > 0 ? { ref: scope === "game" ? G01_THREAD_REF : G01_GENERAL_THREAD_REF, title: scope === "game" ? `Your game vs ${G01.opponentName}` : "About your recent games" } : null,
    messages,
    nextCursor: null,
    game:
      scope === "game"
        ? {
            ref: G01_GAME_REF,
            opponentName: opts.stress ? STRESS_OPPONENT : G01.opponentName,
            userRating: G01.game.userRating,
            opponentRating: G01_OPPONENT_RATING,
            ...(G01.game.userRating !== null ? { userRatingLabel: String(G01.game.userRating) } : {}),
            opponentRatingLabel: String(G01_OPPONENT_RATING),
            userColor: G01.game.userColor,
            result: G01.game.result ?? "*",
            openingName: G01.game.opening?.name ?? null,
          }
        : null,
    analysis: {
      status: analysis,
      gradedPlies: analysis === "done" ? total : Math.round(total * 0.64),
      totalPlies: total,
    },
    quota: fixtureQuota(opts.quota ?? "ok", now),
    limits: { questionMaxChars: COACH_QUESTION_MAX_CHARS },
  };
}

// ── Stress (§4.9 `stress=1`) ────────────────────────────────────────────────────────────────────────────────────
/** 100 characters, the `game_players.opponentName` maximum the contract allows. */
/** tal_fan_77's rating in the P3 review seed (packages/db/seed/review.ts). */
export const G01_OPPONENT_RATING = 1203;
export const STRESS_OPPONENT = "grandmaster_of_the_extremely_long_usernames_that_wrap_and_wrap_again_until_the_layout_breaks_xyz";
/** The longest question the composer accepts. */
export const STRESS_QUESTION = `Why was 19.Qd2 a miss when ${"the bishop on f5 looked defended and my rook on f1 was busy, ".repeat(10)}`.slice(0, COACH_QUESTION_MAX_CHARS);

function stressMessages(messages: CoachMessageView[]): CoachMessageView[] {
  return messages.map((m) =>
    m.role === "user"
      ? { ...m, text: STRESS_QUESTION }
      : { ...m, sentences: [...m.sentences, ...m.sentences, ...m.sentences].slice(0, 12) },
  );
}

/** Chips at the 80-character label maximum. */
export function stressSuggestions(view: PlyView): PlyView {
  const pad = (s: string) => `${s} ${"and what does that mean for the rest of the game".repeat(2)}`.slice(0, 80);
  return { ...view, suggestions: view.suggestions.map((c) => ({ ...c, label: pad(c.label) })) };
}

// ── Scripted streams (§7.3) ─────────────────────────────────────────────────────────────────────────────────────
export type StreamScript =
  | { kind: "answer"; key: G01AnswerKey; quota?: QuotaFixture; replay?: boolean }
  /** One failed check: two sentences, `retract{fromIndex:1}`, then the verified rest (§8.4 regenerate). */
  | { kind: "regenerate"; key: G01AnswerKey }
  | { kind: "fallback"; reason: FallbackReason }
  /** Two sentences, then the connection's `error` frame. */
  | { kind: "error"; code: "upstream_error" | "upstream_timeout" | "internal" }
  /** A stored explanation (`explain`, `meta.model: "stored"`), not counted. */
  | { kind: "stored" };

/**
 * The frames of one CO-3 response for a script, in order. Every sequence passes `coachStreamProblems()` and
 * `CoachStreamEvent` (fixtures.test.ts). `seed` offsets the refs so several streams can share a thread.
 */
export function fixtureFrames(script: StreamScript, seed = 100): CoachStreamEvent[] {
  const meta = (model: "llm" | "stored" | "template", replay = false): CoachStreamEvent => ({
    event: "meta",
    data: { threadRef: G01_THREAD_REF, userMessageRef: fixtureRef(seed), coachMessageRef: fixtureRef(seed + 1), model, replay },
  });
  const sentences = (key: G01AnswerKey, from = 0): CoachStreamEvent[] =>
    g01Answer(key)
      .sentences.slice(from)
      .map((text, k) => ({ event: "sentence", data: { i: from + k, text, verified: true, checks: checksOf(text) } }));
  const quota = (q: QuotaFixture = "ok"): CoachStreamEvent => ({ event: "quota", data: fixtureQuota(q) });
  const done = (verified: boolean, counted: boolean): CoachStreamEvent => ({
    event: "done",
    data: { verified, counted, truncated: false, stopped: false },
  });
  switch (script.kind) {
    case "answer": {
      const key = script.key;
      const status: CoachStreamEvent =
        key === "what_if"
          ? { event: "status", data: { phase: "engine", label: "Checking Nd5 with the engine" } }
          : { event: "status", data: { phase: "thinking" } };
      const body = sentences(key);
      return [
        meta("llm", script.replay ?? false),
        status,
        ...(key === "what_if" ? [{ event: "status", data: { phase: "writing" } } as CoachStreamEvent] : []),
        ...body,
        { event: "annotation", data: { ...g01Annotation(key), i: body.length - 1 } },
        quota(script.quota),
        done(true, !(script.replay ?? false)),
      ];
    }
    case "regenerate": {
      const all = sentences(script.key);
      return [
        meta("llm"),
        { event: "status", data: { phase: "thinking" } },
        ...all.slice(0, 2),
        { event: "retract", data: { fromIndex: 1, reason: "unverified" } },
        { event: "status", data: { phase: "rechecking" } },
        ...sentences(script.key, 1),
        { event: "annotation", data: { ...g01Annotation(script.key), i: all.length - 1 } },
        quota(),
        done(true, true),
      ];
    }
    case "fallback":
      return [
        meta(script.reason === "paused" ? "template" : "llm"),
        { event: "status", data: { phase: script.reason === "engine_unavailable" ? "engine" : "thinking", ...(script.reason === "engine_unavailable" ? { label: "Checking Nd5 with the engine" } : {}) } },
        { event: "fallback", data: fixtureFallback(script.reason) },
        quota(),
        done(false, false),
      ];
    case "error":
      return [
        meta("llm"),
        { event: "status", data: { phase: "thinking" } },
        ...sentences("why_marked").slice(0, 2),
        { event: "error", data: { code: script.code, retryable: true } },
      ];
    case "stored":
      return [
        meta("stored"),
        { event: "status", data: { phase: "writing" } },
        ...sentences("why_marked"),
        { event: "annotation", data: { ...g01Annotation("why_marked"), i: 3 } },
        quota(),
        done(true, false),
      ];
  }
}

/** The SAN a sentence names, as the verifier reports them (`sentence.checks`), for the fixture frames. */
function checksOf(text: string): { san: string; source: "game" | "engine" | "tool" | "whatif" }[] {
  const out: { san: string; source: "game" | "engine" | "tool" | "whatif" }[] = [];
  for (const m of text.matchAll(/\b(?:[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8])[+#]?/g)) {
    const san = m[0];
    if (out.some((c) => c.san === san)) continue;
    out.push({ san, source: san === "Nd5" ? "whatif" : san === "Qd2" || san === "Bg3" ? "game" : "engine" });
  }
  return out.slice(0, 12);
}

/** Wire form of a frame list (what the server writes; the demo's in-memory stream and the reader tests feed it). */
export function framesToSse(frames: readonly CoachStreamEvent[]): string {
  return frames.map((f, id) => `id: ${id}\nevent: ${f.event}\ndata: ${JSON.stringify(f.data)}\n\n`).join("");
}

// ── Demo states (§4.9) ──────────────────────────────────────────────────────────────────────────────────────────
export const DEMO_STATES = [
  "suggested",
  "explain",
  "typing",
  "streaming",
  "stopped",
  "error",
  "ratelimit",
  "paywall",
  "not_ready",
  "offline",
  "in_flight",
] as const;
export type DemoState = (typeof DEMO_STATES)[number];

export const DEMO_PAYWALL_REASONS: readonly SubscriptionReason[] = ["trial_used", "expired", "payment_failed"];

/** The design's typing draft (V3CoachTyping). */
export const DEMO_TYPED_QUESTION = "What if I play Nd5 instead?";
