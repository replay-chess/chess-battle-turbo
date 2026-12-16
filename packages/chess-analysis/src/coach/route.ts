// Round 7, "answer the question asked": the server routes each question to a type, and each type has the claims an
// answer to it must carry when the catalogue has them (the direct answer first). The renderer shows the first
// required claim before anything the model writes, and any other required claim the model left out at the end: what
// the answer is about is decided here, from the question and the data, not by the model.

import type { Claim } from "./claims";

export const QUESTION_TYPES = [
  "whatif",
  "line_explain",
  "safe",
  "undefended",
  "threat",
  "opening",
  "decisive",
  "summary",
  "why_bad",
  "why_move",
  "best",
  "plan",
  "eval",
  "weakness",
  "other",
] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

/** Patterns in test order: the first that matches is the type. */
const PATTERNS: readonly [QuestionType, RegExp][] = [
  ["line_explain", /\b(?:move by move|step by step|one move at a time|walk me through|explain (?:the|that|this|his|her|their|its) (?:line|idea|sequence|variation)|what(?:'s| is) the (?:idea|point) of)\b/i],
  ["safe", /\b(?:safe(?:ly)?|which squares?|where (?:can|could|should) (?:my|the|it|i)\b.*\b(?:go|move|retreat)|retreat|escape)\b/i],
  ["undefended", /\b(?:undefended|unprotected|unguarded|hanging|loose|en prise|defended|defenceless|defenseless|can be taken|protected)\b/i],
  ["threat", /\b(?:threat(?:s|en(?:s|ing)?)?|what does (?:white|black|my opponent|he|she|they) want|danger)\b/i],
  ["opening", /\b(?:opening|book move|book|eco|theory|repertoire)\b/i],
  ["summary", /\b(?:how did (?:the|this|my|it|that) game end|how did it end|how (?:the|this) game ended)\b/i],
  ["decisive", /\b(?:where did i lose|why did i lose|turning point|decisive|lost the game|lose the game|losing move|where did it go wrong|when did (?:it|i|things) go wrong)\b/i],
  ["summary", /\b(?:summar(?:y|ise|ize)|how did (?:the|this|my) game go|overview|recap|tell me about (?:the|this|my) game|how did i (?:do|play))\b/i],
  ["why_move", /\bwhy (?:is|was|does|did) .{0,40}\b(?:so )?(?:strong|good|great|brilliant|best|winning|work|works|the best move)\b/i],
  ["why_bad", /\b(?:why (?:was|is|did)|what was wrong|what(?:'s| is) wrong|mistake|blunder|inaccura\w*|bad move|went wrong|so bad)\b/i],
  ["best", /\b(?:best move|what should i (?:have )?play(?:ed)?|what to play|best here|engine (?:want|wants|suggest|suggests|recommend|recommends)|better move|what was better)\b/i],
  ["plan", /\b(?:plan|strategy|what should i (?:aim|do|be doing)|idea here|how (?:do|should) i continue)\b/i],
  ["eval", /\b(?:who(?:'s| is) (?:better|winning)|evaluation|eval|how (?:good|bad) is (?:my|the|this) position|am i (?:winning|losing|better|worse))\b/i],
  ["weakness", /\b(?:weak(?:ness|nesses)?|improve|study|practi[cs]e|work on|train(?:ing)?)\b/i],
];

/** Chip keys that name their type (the chip's own question text is classified too). */
const CHIP_TYPES: Readonly<Record<string, QuestionType>> = {
  why_bad: "why_bad",
  what_if: "whatif",
  best_move: "best",
  plan: "plan",
  threat: "threat",
  threats: "threat",
  opening: "opening",
  summary: "summary",
};

/**
 * The type of a question. `previousKeys` are the claim keys of the thread's last answer: a follow-up ("that line",
 * "after that", "move by move") about a line the last answer quoted is a line explanation of that line.
 */
export function classifyQuestion(text: string, opts: { chipKey?: string | null; whatIf?: boolean } = {}): QuestionType {
  if (opts.whatIf) return "whatif";
  const chip = opts.chipKey ? CHIP_TYPES[opts.chipKey.split(/[:]/)[0] ?? ""] : undefined;
  if (chip) return chip;
  for (const [type, re] of PATTERNS) if (re.test(text)) return type;
  return "other";
}

/** A follow-up: the question points back at the last answer. */
export function isFollowUp(text: string): boolean {
  return /\b(?:that line|this line|that move|this move|after that|there|that one|it|then what|and then|what next|more|explain that|why\??$)\b/i.test(text) && text.split(/\s+/).length <= 14;
}

/** The thread's last answer: the line it quoted (its claim key prefix), if any. */
export function lineOfAnswer(previousKeys: readonly string[]): string | null {
  for (const k of previousKeys) {
    const m = /^((?:line\.(?:best|reply|game)\.\d+)|whatif|game\.decisive\.\d+\.(?:reply|game))\./.exec(k);
    if (m) return m[1] as string;
  }
  return null;
}

/** Squares of the member's pieces the question names: "e5", or "my queen" (when they have one of that kind). */
function namedSquares(claims: readonly Claim[], text: string): string[] {
  const sqs = [...text.matchAll(/(?<![A-Za-z0-9])([a-h][1-8])(?![A-Za-z0-9])/g)].map((m) => m[1] as string);
  const word = /\bmy (queen|rook|bishop|knight|king|pawn)\b/i.exec(text)?.[1]?.toLowerCase();
  const out = sqs.filter((sq) => claims.some((c) => c.key === `sq.now.${sq}`));
  if (word && out.length === 0) for (const c of claims) if (/^sq\.now\.[a-h][1-8]$/.test(c.key) && c.text.toLowerCase().startsWith(`your ${word} on`)) out.push(c.key.slice(7));
  return [...new Set(out)];
}

/** The question names the game's opening ("the Pirc"). */
function openingNamed(claims: readonly Claim[], text: string): boolean {
  const name = String(claims.find((c) => c.key === "game.opening")?.params.name ?? "");
  const word = name.split(/[\s:,]+/)[0];
  return !!word && word.length > 2 && new RegExp(`\\b${word}\\b`, "i").test(text);
}

/** A question that is not in English (the coach answers in English for now). */
export function notEnglish(text: string): boolean {
  const letters = text.replace(/[^\p{L}]/gu, "");
  if (letters.length < 4) return false;
  const latin = letters.replace(/[^A-Za-z]/g, "").length;
  if (latin / letters.length < 0.6) return true;
  // Latin-script questions in another language: none of the common English function words, several foreign ones.
  const words = text.toLowerCase().split(/[^a-zà-ÿ']+/).filter(Boolean);
  const en = words.filter((w) => EN_WORDS.has(w)).length;
  const other = words.filter((w) => FOREIGN_WORDS.has(w)).length;
  return en === 0 && other >= 2;
}
const EN_WORDS = new Set("the a an is was what why how my i me you your this that it which where when who did do does should can could move game here there best bad good".split(" "));
const FOREIGN_WORDS = new Set("el la los las es por qué que mi mis movimiento jugada partida le les est pourquoi quel quelle mon coup der die das ist warum mein zug spiel il è perché mossa o é porque meu lance".split(" "));

export interface Route {
  type: QuestionType;
  /** Claim keys, in the order the answer should carry them; the first is the direct answer. */
  required: string[];
}

/**
 * The required claims of a question on a catalogue. `ply` is the turn's ply (the position before the next move);
 * `previousKeys` the last answer's claim keys (follow-ups).
 */
export function routeQuestion(
  claims: readonly Claim[],
  q: { text: string; chipKey?: string | null; whatIf?: boolean; ply?: number; previousKeys?: readonly string[] },
): Route {
  const has = new Set(claims.map((c) => c.key));
  const keys = (re: RegExp) => claims.filter((c) => re.test(c.key)).map((c) => c.key);
  const first = (...ks: string[]) => ks.filter((k) => has.has(k));
  const ply = q.ply ?? 0;
  let type = classifyQuestion(q.text, { chipKey: q.chipKey, whatIf: q.whatIf });
  const prevLine = q.previousKeys ? lineOfAnswer(q.previousKeys) : null;
  if (prevLine && isFollowUp(q.text) && (type === "other" || type === "line_explain" || type === "why_bad")) type = "line_explain";
  const required: string[] = [];
  const push = (...ks: string[]) => {
    for (const k of ks) if (has.has(k) && !required.includes(k)) required.push(k);
  };
  // The move the question is about: one it names (SAN in the text, a move of a move claim), else the last move.
  const named = claims.find((c) => /^move\.\d+\.played$/.test(c.key) && c.moves.some((m) => m && q.text.includes(m)));
  const moveP = named ? Number(named.key.split(".")[1]) : has.has(`move.${ply - 1}.played`) ? ply - 1 : ply;
  switch (type) {
    case "whatif":
      push(...first("whatif.illegal", "whatif.no_engine", "whatif.loses", "whatif.reply", "whatif.line", "whatif.point", "whatif.eval"));
      break;
    case "line_explain": {
      const base = prevLine ?? (has.has(`line.best.${ply}.line`) ? `line.best.${ply}` : null);
      if (base) push(`${base}.line`, ...keys(new RegExp(`^${base.replace(/\./g, "\\.")}\\.note\\.\\d+$`)), `${base}.point`);
      break;
    }
    case "safe":
      push(...keys(/^safe\.[a-h][1-8]\.(?:list|none)$/), ...keys(/^safe\.[a-h][1-8]\.keeps$/), "pos.best");
      break;
    case "undefended": {
      // A piece the question names ("is my queen on e5 defended?") first; else the complete list.
      const named = namedSquares(claims, q.text);
      if (named.length > 0) push(...named.map((sq) => `sq.now.${sq}`), ...named.map((sq) => `sq.now.${sq}.hanging`));
      push("pos.undefended", ...keys(/^threat\./), ...keys(/^sq\.now\.[a-h][1-8]\.hanging$/));
      break;
    }
    case "threat":
      push(...keys(/^threat\./), "pos.check");
      break;
    case "opening":
      push("game.opening", "game.book", "game.left_book", "game.opening_notes", "game.opening_no_notes");
      break;
    case "decisive":
    case "summary": {
      const decisive = keys(/^game\.decisive\.\d+$/);
      const dk = decisive[0]?.split(".")[2];
      if (type === "summary") push("game.ending_eval", "game.result", "game.ending");
      push(...decisive.slice(0, 1));
      if (dk) push(`game.decisive.${dk}.reply.point`, `game.decisive.${dk}.reply.line`);
      if (type === "summary") {
        const good = claims.find((c) => c.kind === "moment" && c.params.by === "you" && ["BRILLIANT", "GREAT"].includes(String(c.params.grade)));
        if (good) push(good.key);
        push("game.counts.you");
      }
      else push("game.ending_eval", "game.result", "game.ending");
      break;
    }
    case "why_move":
      push(`move.${moveP}.grade`, `line.best.${moveP}.line`, `line.best.${moveP}.note.0`, ...keys(new RegExp(`^move\\.${moveP}\\.fx\\.`)), `line.best.${moveP}.point`);
      if (moveP === ply) push("pos.best");
      break;
    case "why_bad":
      push(`move.${moveP}.grade`, `move.${moveP}.compare`, `move.${moveP}.engine_kept`, `move.${moveP}.allowed`, `line.best.${moveP}.point`, `line.reply.${moveP + 1}.point`);
      break;
    case "best":
      push("pos.best", "plan.position", `line.best.${ply}.line`, `line.best.${ply}.point`);
      break;
    case "plan":
      // "The usual plan in the Pirc": the opening's authored notes (or the honest "no notes yet"), then the position.
      if (/\b(?:usual|typical|normally|in general|opening)\b/i.test(q.text) || openingNamed(claims, q.text)) push("game.opening", "game.opening_notes", "game.opening_no_notes");
      push("plan.position", `line.best.${ply}.line`, `line.best.${ply}.note.1`, `line.best.${ply}.note.2`, ...keys(/^threat\./).slice(0, 1), "game.opening_notes");
      break;
    case "eval":
      push("pos.eval", "pos.material");
      break;
    case "weakness":
      push("weakness.top", ...keys(/^weakness\.\d+$/), "study.themes", "study.week_plan");
      break;
    case "other":
      break;
  }
  if (notEnglish(q.text)) required.unshift(...first("meta.english").filter((k) => !required.includes(k)));
  return { type, required };
}
