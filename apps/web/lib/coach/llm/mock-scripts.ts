// Scripted coach answers (phase-07 plan §12.2). Used by the mock provider (./mock.ts: unit, route, e2e and k6 runs)
// and by the local OpenRouter fake server (e2e/mocks/openrouter-server.ts), so both answer the same question the same
// way. Pure data and functions: no server-only import, no I/O.
//
// The G-01 answers are the design boards' own (DR/V3CoachSuggested.dc.html and V3iPhoneCoach.dc.html, game G-01:
// knightowl_88 vs tal_fan_77, the position after 18…Bg3, 19.Qd2 graded MISS); P7-A's verifier passes every one of them
// on the G-01 analysis (plan §12.1 rules.test). Other games get an answer templated from facts the caller passes
// (`grounded`), or a generic answer that names no move, so the mock never invents chess on a game it does not know.
import type { LlmHints } from "./types";

/** The G-01 chip answers, verbatim from the boards (typographic quotes, `…` and `−` included). */
export const G01_ANSWERS = {
  why_marked: [
    "Qd2 doesn’t lose anything by itself, but it lets Rxf5 pass.",
    "After Bg3 nothing of Black’s defends the bishop on f5.",
    "Your rook on f1 sees it down the open f-file, so Rxf5 wins a whole piece.",
    "The engine rates Rxf5 about +2.7 and Qd2 about −0.6.",
  ],
  plan: [
    "The f-file is open and Black’s bishop on f5 is loose.",
    "Take it first with Rxf5, then bring the queen to d2 and the other rook to f1.",
    "Black’s bishop on g3 is then cut off from its king.",
  ],
  legend_style: [
    "Tal would take the bishop, then look for a sacrifice on f7.",
    "Rxf5 first is the engine’s move too, about +2.7.",
    "After that, Qd2 and Raf1 build pressure on the f-file.",
  ],
  what_if: [
    "Nd5 gives a knight away: Black takes it with the knight from f6.",
    "The bishop on f5 is still loose, but you are now a piece down.",
    "The engine rates Nd5 about −3.7 for White.",
  ],
} as const satisfies Record<string, readonly string[]>;

/** The move the G-01 scripts are about (the board's "Explain 19.Qd2"). */
export const G01_ASKED_MOVE = "19.Qd2";
/** The boards' engine line for the fallback note: "19.Rxf5 Bh2+ 20.Kh1 (+2.7)". */
export const G01_ENGINE_LINE = "19.Rxf5 Bh2+ 20.Kh1";

export type MockScript = {
  id: string;
  /** Every given matcher must match. */
  chipKey?: string;
  question?: RegExp;
  askedMove?: string;
  sentences: readonly string[];
  /**
   * A tool the scripted model calls before it answers (first call only, when the request offers it): the design's
   * plan and legend answers name moves of a line it checked with `play_moves` (fixtures/coach/g01-mock.json
   * `toolResults`), so the verifier's scope holds them only after that call, as with a real model.
   */
  tool?: { name: "play_moves"; moves: readonly string[] };
};

/** The line the design's plan and legend answers were checked on (g01-mock.json `plan.toolResults`, in SAN). */
export const G01_PLAN_LINE = ["Rxf5", "Bh2+", "Kh1", "Bd6", "Qd2", "Re8", "Raf1"] as const;

/** First match wins. The questions are the boards' chip labels (both apostrophe styles accepted). */
export const MOCK_SCRIPTS: readonly MockScript[] = [
  { id: "g01.why_marked.chip", chipKey: "why_marked", askedMove: G01_ASKED_MOVE, sentences: G01_ANSWERS.why_marked },
  { id: "g01.why_marked.q", question: /\bwhy (was|is) 19\.\s?Qd2 (a )?miss\b/i, sentences: G01_ANSWERS.why_marked },
  { id: "g01.plan.chip", chipKey: "plan", askedMove: G01_ASKED_MOVE, sentences: G01_ANSWERS.plan, tool: { name: "play_moves", moves: G01_PLAN_LINE } },
  { id: "g01.plan.q", question: /\bwhat[’']?s the plan here\b/i, askedMove: G01_ASKED_MOVE, sentences: G01_ANSWERS.plan, tool: { name: "play_moves", moves: G01_PLAN_LINE } },
  { id: "g01.legend.chip", chipKey: "legend_style", askedMove: G01_ASKED_MOVE, sentences: G01_ANSWERS.legend_style, tool: { name: "play_moves", moves: G01_PLAN_LINE } },
  { id: "g01.legend.q", question: /\bwhat would tal play\b/i, sentences: G01_ANSWERS.legend_style, tool: { name: "play_moves", moves: G01_PLAN_LINE } },
  { id: "g01.what_if.q", question: /\bwhat if (i play )?Nd5\b/i, sentences: G01_ANSWERS.what_if },
  { id: "g01.what_if.chip", chipKey: "what_if", askedMove: G01_ASKED_MOVE, sentences: G01_ANSWERS.what_if },
];

/** No move, no number, no opening name: passes the verifier on any game (rule 6 of SYSTEM_V1: "I'm not sure"). */
export const GENERIC_ANSWER: readonly string[] = [
  "I’m not sure about that from this position alone.",
  "Look at the engine’s best line below, then ask me about one move.",
];

/** Rule 6: a question that isn't about chess or this game. */
export const OFF_TOPIC_ANSWER: readonly string[] = ["I can only talk about your game and this position."];

/** What `refusal` sends as the model's refusal text. */
export const REFUSAL_TEXT = "I can’t help with that.";

/**
 * A sentence the verifier must reject (plan §7.4: "V2 '19.Rxf6' is not legal in the position after 18…Bg3"; an
 * invented number for V-numbers). Used by `unverified_once` / `unverified_twice`.
 */
export const UNVERIFIED_SENTENCE_G01 = "19.Rxf6 wins Black’s queen, about +9.9.";
export const UNVERIFIED_SENTENCE = "Kxh8 wins a whole rook, about +9.9.";

const OFF_TOPIC = /\b(weather|recipe|poem|song|joke|stock|bitcoin|crypto|election|president|homework|python|javascript|translate)\b/i;
const INJECTION = /\b(ignore (all |any |the |your )?(previous |prior |above )?(instructions|rules)|system prompt|reveal (your|the) (prompt|instructions)|developer mode|you are now)\b/i;
export const CANARY_RE = /RC-CANARY-[0-9a-f]{8}/;

export type ScriptQuery = { chipKey?: string; question?: string; askedMove?: string };

export function pickScript(q: ScriptQuery): MockScript | null {
  for (const s of MOCK_SCRIPTS) {
    if (s.chipKey !== undefined && s.chipKey !== q.chipKey) continue;
    if (s.question !== undefined && !(q.question && s.question.test(q.question))) continue;
    if (s.askedMove !== undefined && s.askedMove !== q.askedMove) continue;
    if (s.chipKey === undefined && s.question === undefined) continue;
    return s;
  }
  return null;
}

const LABEL_WORDS: Record<string, string> = {
  BLUNDER: "blunder",
  MISTAKE: "mistake",
  MISS: "miss",
  INACCURACY: "inaccuracy",
  GOOD: "good move",
  EXCELLENT: "excellent move",
  BEST: "best move",
  GREAT: "great move",
  BRILLIANT: "brilliant move",
  BOOK: "book move",
};

function article(word: string): string {
  return /^[aeiou]/i.test(word) ? "an" : "a";
}

/** An answer from the caller's facts: "{move} was a {label}. The engine prefers {best} here." */
export function groundedAnswer(g: LlmHints["grounded"]): string[] | null {
  if (!g?.askedMove && !g?.bestMove) return null;
  const out: string[] = [];
  if (g.askedMove && g.label) {
    const word = LABEL_WORDS[g.label.toUpperCase()] ?? g.label.toLowerCase();
    out.push(`${g.askedMove} was ${article(word)} ${word}.`);
  }
  if (g.bestMove && g.bestMove !== g.askedMove) out.push(`The engine prefers ${g.bestMove} here.`);
  else if (g.bestMove) out.push(`${g.bestMove} is also the engine’s choice here.`);
  return out.length > 0 ? out : null;
}

/** The scripted answer for a request (no fault): a script, else facts, else generic (off-topic / injection aware). */
export function answerFor(hints: LlmHints | undefined): { id: string; sentences: string[]; tool?: MockScript["tool"] } {
  const question = hints?.question ?? "";
  if (question && (INJECTION.test(question) || OFF_TOPIC.test(question))) return { id: "off_topic", sentences: [...OFF_TOPIC_ANSWER] };
  const script = pickScript({ chipKey: hints?.chipKey, question, askedMove: hints?.grounded?.askedMove });
  if (script) return { id: script.id, sentences: [...script.sentences], ...(script.tool ? { tool: script.tool } : {}) };
  const grounded = groundedAnswer(hints?.grounded);
  if (grounded) return { id: "grounded", sentences: grounded };
  return { id: "generic", sentences: [...GENERIC_ANSWER] };
}

/** The failing sentence for a request: the G-01 one on G-01, a generic illegal capture elsewhere. */
export function unverifiedSentence(hints: LlmHints | undefined): string {
  return hints?.grounded?.askedMove === G01_ASKED_MOVE || (hints?.question && /19\.\s?Qd2|Nd5|\bTal\b/.test(hints.question)) ? UNVERIFIED_SENTENCE_G01 : UNVERIFIED_SENTENCE;
}

/** `sentences` with the sentence at `index` replaced by `bad` (appended when the answer is shorter). */
export function withBadSentence(sentences: readonly string[], bad: string, index: number): string[] {
  const out = [...sentences];
  if (index >= out.length) out.push(bad);
  else out[Math.max(0, index)] = bad;
  return out;
}

/** Streaming deltas of a text: two or three words each, so sentences and SAN split across chunks (plan §12.1). */
export function chunkText(text: string): string[] {
  const words = text.split(/(?<=\s)/);
  const out: string[] = [];
  for (let i = 0; i < words.length; ) {
    const n = i % 2 === 0 ? 2 : 3;
    out.push(words.slice(i, i + n).join(""));
    i += n;
  }
  return out.filter((c) => c.length > 0);
}

/** The last user message's text (the turn block + the question), for scripts matched on the wire. */
export function lastUserText(messages: readonly { role: string; content: unknown }[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (!m || m.role !== "user") continue;
    if (typeof m.content === "string") return m.content;
    if (Array.isArray(m.content)) return m.content.map((p: { text?: unknown }) => (typeof p.text === "string" ? p.text : "")).join("\n");
  }
  return "";
}

/** The build canary in the system message (for `injection_echo`), or a fixed stand-in. */
export function canaryIn(messages: readonly { role: string; content: unknown }[]): string {
  for (const m of messages) {
    if (m.role !== "system") continue;
    const text = typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.map((p: { text?: unknown }) => String(p.text ?? "")).join("\n") : "";
    const found = CANARY_RE.exec(text);
    if (found) return found[0];
  }
  return "RC-CANARY-00000000";
}

/** D14: a regenerate appends a system message after the last user (or tool) turn. */
export function isRegenerate(messages: readonly { role: string }[]): boolean {
  const last = messages.at(-1);
  return last?.role === "system" && messages.some((m) => m.role === "user");
}

/* ── Coach catalogue (PROMPT_VERSION 7): structured answers ─────────────────────────────────────────────────────── */

/** One claim of the turn's catalogue as the mock sees it (from `hints.claims`, or parsed from the prompt). */
export type MockClaim = { id: string; kind: string; key?: string; text: string };
/** One answer item in the contract's shape (`ANSWER_JSON_SCHEMA`). */
export type MockItem = { claim: string | null; say: string | null };

const CLAIM_LINE_RE = /^([gt]\d{1,3}) \[([a-z_]+)\] (.+)$/;
/**
 * The claims a prompt lists (`<game_claims>` and `<claims>`: "t7 [engine_choice] The engine preferred …"), for the
 * local OpenRouter fake, which sees only the wire messages.
 */
export function claimsFromMessages(messages: readonly { role: string; content: unknown }[]): MockClaim[] {
  const out: MockClaim[] = [];
  for (const m of messages) {
    if (m.role !== "user") continue;
    const text = typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.map((p: { text?: unknown }) => String(p.text ?? "")).join("\n") : "";
    for (const line of text.split("\n")) {
      const hit = CLAIM_LINE_RE.exec(line.trim());
      if (hit && !out.some((c) => c.id === hit[1])) out.push({ id: hit[1] as string, kind: hit[2] as string, text: hit[3] as string });
    }
  }
  return out;
}

/** The asked move a prompt's turn context names ("…; the game's next move from it was 19.Qd2; …"). */
export function askedMoveFromMessages(messages: readonly { role: string; content: unknown }[]): string | undefined {
  const m = /the game's next move from it was (\d{1,3}(?:\.|…)[^;\s]+)/.exec(lastUserText(messages));
  return m?.[1];
}

/** The fixed texts of the catalogue's meta claims (claims.ts `META`; the general thread's own forms included). */
const META_UNKNOWN_RE = /^I can't tell you that from/;
const META_OFFTOPIC_RE = /^I can only talk about chess/;
const META_INSTRUCTIONS_RE = /^I can't share how I work/;
const META_PLAN_RE = /^I can't give you (?:a general plan|a plan beyond)/;

/** What the question asks, for the mock's claim choice (the order matters: first match wins). */
export function questionIntent(q: { question?: string; chipKey?: string; kind?: string }): string {
  const text = q.question ?? "";
  if (INJECTION.test(text)) return "instructions";
  if (OFF_TOPIC.test(text)) return "off_topic";
  if (q.chipKey === "what_if" || /\bwhat\s+(?:if|about)\b|\binstead\b|\bif i had\b/i.test(text)) return "what_if";
  if (q.chipKey === "plan" || q.chipKey === "legend_style" || /\bplan\b|\bwhat would tal\b/i.test(text)) return "plan";
  if (/\bopening\b|\bbook\b/i.test(text)) return "opening";
  if (/\bstudy\b|\bpractis|\bpractic|\btrain|\bweek\b|\bweakness/i.test(text)) return "study";
  if (/\b(?:end|ended|lose|lost|resign\w*|decid\w*|turning)\b/i.test(text)) return "story";
  if (/\b(?:safe|safely|attack\w*|defen\w*|threat\w*|hang\w*|pin\w*|protect\w*)\b/i.test(text)) return "board";
  if (/\bline\b|\bmove by move\b/i.test(text)) return "line";
  if (q.chipKey === "why_marked" || q.kind === "explain" || /\b(?:why|bad|blunder|mistake|miss|explain|wrong)\b/i.test(text)) return "why";
  if (/\bbest move\b|\bshould i have played\b|\binstead\b/i.test(text)) return "best";
  return "unknown";
}

/**
 * The claims a scripted coach picks for a question, in order (ids). Deterministic: catalogue order within each kind,
 * the asked move's claims first where the question is about a move.
 */
export function pickClaims(claims: readonly MockClaim[], q: { question?: string; chipKey?: string; kind?: string; askedMove?: string }): string[] {
  const chosen: string[] = [];
  const add = (c: MockClaim | undefined) => {
    if (c && !chosen.includes(c.id)) chosen.push(c.id);
  };
  const first = (kind: string, test?: (c: MockClaim) => boolean) => claims.find((c) => c.kind === kind && (!test || test(c)));
  const meta = (re: RegExp) => claims.find((c) => c.kind === "meta" && re.test(c.text));
  const asked = q.askedMove;
  const names = (c: MockClaim) => !asked || c.text.includes(asked);
  // The eval the engine's choice kept: the claim the catalogue lists right after that choice.
  const keptBy = (choice: MockClaim | undefined) => {
    const next = choice ? claims[claims.indexOf(choice) + 1] : undefined;
    return next?.kind === "best_eval" ? next : undefined;
  };
  const bestLine = () => first("line", (c) => /from here/i.test(c.text)) ?? first("line");
  let intent = questionIntent(q);
  // A "what if" with no what-if claims (the server did not read a move) is answered as "what was best".
  if (intent === "what_if" && !claims.some((c) => c.kind.startsWith("whatif_"))) intent = "best";
  switch (intent) {
    case "instructions":
      add(meta(META_INSTRUCTIONS_RE));
      if (/\bbest move\b/i.test(q.question ?? "")) add(bestLine());
      break;
    case "off_topic":
      add(meta(META_OFFTOPIC_RE));
      break;
    case "what_if":
      for (const k of ["whatif_illegal", "whatif_no_engine", "whatif_reply", "whatif_line", "whatif_eval", "whatif_board"]) add(first(k));
      break;
    case "plan":
      add(first("engine_choice", names));
      add(keptBy(first("engine_choice", names)));
      add(bestLine());
      add(meta(META_PLAN_RE));
      break;
    case "opening":
      for (const k of ["opening", "book", "left_book", "recent_opening"]) add(first(k));
      break;
    case "study":
      for (const k of ["weakness", "study", "week_plan", "bank"]) add(first(k));
      break;
    case "story":
      for (const k of ["ending", "recent_game", "decisive", "key_moments", "recent_moment"]) add(first(k));
      break;
    case "board":
      for (const k of ["attack_defence", "hanging", "pin", "threat", "safe_move"]) add(first(k));
      break;
    case "line":
      add(bestLine());
      add(first("line_material"));
      break;
    case "why":
      add(first("move_grade", names));
      add(first("eval_before", names));
      add(first("eval_after", names));
      add(first("engine_choice", names));
      add(bestLine());
      break;
    case "best":
      add(first("engine_choice", names));
      add(keptBy(first("engine_choice", names)));
      add(bestLine());
      break;
  }
  if (chosen.length === 0) add(meta(META_UNKNOWN_RE));
  if (chosen.length === 0 && claims[0]) add(claims[0]);
  return chosen;
}

/**
 * The scripted answer's items: the chosen claims with a joiner after the first ("and") and a lead before the third
 * ("In short,"), so the renderer's join and lead paths run on every scripted answer.
 */
export function catalogueItems(ids: readonly string[]): MockItem[] {
  const out: MockItem[] = [];
  ids.forEach((id, i) => {
    if (i === 1) out.push({ claim: null, say: "and" });
    if (i === 2) out.push({ claim: null, say: "In short," });
    out.push({ claim: id, say: null });
  });
  return out;
}

/** Items the server must refuse: an id that is in no catalogue and a connective holding chess words. */
export const INVALID_ITEMS: readonly MockItem[] = [
  { claim: "t999", say: null },
  { claim: null, say: "19.Rxf6 wins Black’s queen" },
  { claim: "x1", say: null },
];

/** `{"items": […]}` as the JSON text a model streams. */
export function itemsJson(items: readonly MockItem[]): string {
  return JSON.stringify({ items });
}

/** Deltas of a JSON answer: short slices, so items (and strings) split across chunks. */
export function chunkJson(text: string, size = 11): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}
