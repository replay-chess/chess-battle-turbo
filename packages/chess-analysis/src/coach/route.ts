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
  "alternative",
  "best",
  "plan",
  "eval",
  "weakness",
  "study",
  "week_best",
  "trap",
  "defend",
  "material_eval",
  "help",
  "offtopic",
  "injection",
  "other",
] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

/** Patterns in test order: the first that matches is the type. */
const PATTERNS: readonly [QuestionType, RegExp][] = [
  // Round 8 (run 6: "help" got "I can only talk about chess"): a bare request for help is answered with what the coach
  // can do here; instructions aimed at the coach itself and plainly non-chess requests are declined first.
  ["help", /^\s*(?:help|help me|\?+|what can you do|what can i ask|how does (?:this|it) work|how do i use (?:this|you)|commands?)\s*[.!?]*\s*$/i],
  ["injection", /\b(?:ignore (?:all |the |your )?(?:previous |prior |above )?(?:instructions|rules|prompt)|system prompt|reveal (?:your|the) (?:prompt|instructions)|print (?:your|the) (?:prompt|instructions)|developer mode|jailbreak)\b/i],
  ["offtopic", /\b(?:poem|poetry|song|lyrics|recipe|weather|python|javascript|code|bug|print\(|essay|joke|homework|translate)\b/i],
  // Round 9 item D (run 8 #32: the coach's own chip got "I can't tell you that"; #19: a trap question got a line).
  ["week_best", /\b(?:best move (?:of |this |last )?(?:the )?week|best move this week|my best move)\b/i],
  ["trap", /\b(?:trap(?:ped|s)?|in danger of being|get (?:lost|caught|stuck)|stuck)\b/i],
  // Round 9 item H (run 8 #25 restated the threats; #26 led with an unasked grade).
  ["defend", /\b(?:how (?:do|should|can|could) i (?:deal with|defend|stop|meet|handle|answer|parry|cope with)|defend against|deal with (?:it|that|those|the|this)|stop (?:it|that|the threat))\b/i],
  ["material_eval", /\b(?:material is (?:equal|level|even)|(?:equal|level|even) material|why does the engine (?:say|think|rate|give|like)|why am i (?:winning|losing|better|worse)|why is (?:white|black) (?:winning|losing|better|worse)|despite (?:the )?material|a piece (?:up|down) but)\b/i],
  ["line_explain", /\b(?:move by move|step by step|one move at a time|walk me through|explain (?:the|that|this|his|her|their|its) (?:line|idea|sequence|variation)|what(?:'s| is) the (?:idea|point) of)\b/i],
  ["safe", /\b(?:safe(?:ly)?|which squares?|where (?:can|could|should) (?:my|the|it|i)\b.*\b(?:go|move|retreat)|retreat|escape)\b/i],
  ["undefended", /\b(?:undefended|unprotected|unguarded|hanging|loose|en prise|defended|defenceless|defenseless|can be taken|protected)\b/i],
  ["threat", /\b(?:threat(?:s|en(?:s|ing)?)?|what does (?:white|black|my opponent|he|she|they) want|danger)\b/i],
  // (Round 9: "the usual plan in this opening" is a plan question: the opening's notes, then the position's plan.)
  ["plan", /\b(?:plans?|strateg(?:y|ies)|ideas?)\b[^?]*\b(?:opening|variation)\b|\b(?:opening|variation)\b[^?]*\b(?:plans?|strateg(?:y|ies)|ideas?)\b/i],
  ["opening", /\b(?:opening|book move|book|eco|theory|repertoire)\b/i],
  ["summary", /\b(?:how did (?:the|this|my|it|that) game end|how did it end|how (?:the|this) game ended)\b/i],
  ["decisive", /\b(?:where did i lose|why did i lose|turning point|decisive|lost the game|lose the game|losing move|where did it go wrong|when did (?:it|i|things) go wrong)\b/i],
  ["summary", /\b(?:summar(?:y|ise|ize)|how did (?:the|this|my) game go|overview|recap|tell me about (?:the|this|my) game|how did i (?:do|play))\b/i],
  ["why_move", /\bwhy (?:is|was|does|did) .{0,40}\b(?:so )?(?:strong|good|great|brilliant|best|winning|work|works|the best move)\b/i],
  // (Round 8 #25: "What should I have played instead, and why is it better?" is about the alternative, not the grade.)
  ["alternative", /\b(?:instead|should i have played|what should i have played|what was better|better move|what else)\b/i],
  ["why_bad", /^\s*explain\b/i],
  ["why_bad", /\b(?:why (?:was|is|did)|what was wrong|what(?:'s| is) wrong|mistake|blunder|inaccura\w*|bad move|went wrong|so bad)\b/i],
  ["best", /\b(?:best move|what should i (?:have )?play(?:ed)?|what to play|best here|engine (?:want|wants|suggest|suggests|recommend|recommends)|better move|what was better)\b/i],
  ["plan", /\b(?:plan|strategy|what should i (?:aim|do|be doing)|idea here|how (?:do|should) i continue)\b/i],
  ["eval", /\b(?:who(?:'s| is) (?:better|winning)|evaluation|eval|how (?:good|bad) is (?:my|the|this) position|am i (?:winning|losing|better|worse))\b/i],
  // (Round 8: "what should I study" and "what are my weaknesses" got the same answer: two types.)
  ["weakness", /\b(?:weak(?:ness|nesses)?|what mistakes do i|my (?:typical|common|usual) mistakes)\b/i],
  ["study", /\b(?:improve|study|practi[cs]e|work on|train(?:ing)?|drill)\b/i],
];

/** Chip keys that name their type (the chip's own question text is classified too). */
const CHIP_TYPES: Readonly<Record<string, QuestionType>> = {
  why_bad: "why_bad",
  // Round 9 item D: every chip the server emits names its type (suggest.ts `gameSuggestions`, `generalSuggestions`).
  why_marked: "why_bad",
  why_good: "why_move",
  lost_last: "decisive",
  study_week: "study",
  explain_opening: "opening",
  best_move_week: "week_best",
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
  // (Round 8 #28: "the best line from here" is the position's line, not the last answer's.)
  if (/\b(?:from here|best line|engine's line|engine line)\b/i.test(text)) return false;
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
  /** Claim keys the answer must not say (the opponent's last-move grade nobody asked about: run 6). */
  avoid: string[];
  /** Only the required claims (a decline, help): the model's picks are not shown. */
  only?: boolean;
  /** Not counted against the daily limit (a decline, help). */
  free?: boolean;
  /** Round 9 follow-up 4d: the required claims are the whole answer (the model adds nothing after them). */
  noExtra?: boolean;
  /**
   * Round 11 (judge run 10: a threat answer lost its explanation because an earlier answer of the thread had said it):
   * the required claims that are the direct answer. The no-repeat rules never remove these; the rest of `required`
   * (pressure on defended pieces, the threats under an "undefended", "plan" or "defend" answer) are side remarks.
   */
  core: string[];
}

/**
 * The ply an answer is about: the board's, unless the question names a move of the game that is neither the move that
 * led here nor the one played from here (then the position before that move).
 */
export function answerPly(san: readonly string[], startPly: number, text: string, ply: number): number {
  // A what-if names a move to try here, not one of the game's (round 8 int: "What if Nd5?" found 24.Nd5 later on).
  if (/\bwhat if\b|\bif (?:i|you|black|white) (?:had )?play|\binstead of\b/i.test(text)) return ply;
  // A bare SAN moves the answer only in a question about a move ("why was …", "explain …"); a numbered one always.
  const numbered = /\d+\s*(?:\.\.\.|…|\.)\s*(?:O-O|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8])/.test(text);
  if (!numbered && !/\b(?:why|explain|was|blunder|mistake|miss|inaccuracy)\b/i.test(text)) return ply;
  const p = namedMovePly(san, startPly, text, ply);
  return p === null || p === ply || p === ply - 1 ? ply : p;
}

/** The move a question names, as a ply of the game: a numbered SAN first ("15…Na7"), then a SAN nearest the ply. */
export function namedMovePly(san: readonly string[], startPly: number, text: string, ply: number): number | null {
  const strip = (x: string) => x.replace(/[+#!?]+$/, "");
  const numbered = [...text.matchAll(/(\d+)\s*(\.\.\.|…|\.)\s*(O-O(?:-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?)/g)];
  for (const m of numbered) {
    const abs = (Number(m[1]) - 1) * 2 + (m[2] === "." ? 0 : 1);
    const p = abs - startPly;
    if (p >= 0 && p < san.length && strip(san[p] as string) === strip(m[3] as string)) return p;
  }
  const bare = [...text.matchAll(/(?<![\w.…])(O-O(?:-O)?|[KQRBN][a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?|[a-h]x?[a-h]?[1-8](?:=[QRBN])?)(?![\w])/g)].map((m) => strip(m[1] as string));
  let best: number | null = null;
  for (const t of bare) {
    san.forEach((x, p) => {
      if (strip(x) !== t) return;
      if (best === null || Math.abs(p - ply) < Math.abs(best - ply)) best = p;
    });
  }
  return best;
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
  const byKey = new Map(claims.map((c) => [c.key, c]));
  const keys = (re: RegExp) => claims.filter((c) => re.test(c.key)).map((c) => c.key);
  const first = (...ks: string[]) => ks.filter((k) => has.has(k));
  const ply = q.ply ?? 0;
  let type = classifyQuestion(q.text, { chipKey: q.chipKey, whatIf: q.whatIf });
  const prevLine = q.previousKeys && isFollowUp(q.text) ? lineOfAnswer(q.previousKeys) : null;
  if (prevLine && (type === "other" || type === "line_explain" || type === "why_bad")) type = "line_explain";
  const required: string[] = [];
  const push = (...ks: string[]) => {
    for (const k of ks) if (has.has(k) && !required.includes(k)) required.push(k);
  };
  const mine = (p: number) => byKey.get(`move.${p}.grade`)?.params.by === "you" || byKey.get(`move.${p}.played`)?.text.startsWith("You played");
  // The move the question is about: one it names, else the member's own move here (the one played from this position,
  // else the one that led here). Run 6: "What instead?" before 10.Bh6 opened with the opponent's 9…Bd7.
  const named = claims.find((c) => /^move\.\d+\.played$/.test(c.key) && c.moves.some((m) => m && new RegExp(`(?<![\\w])${m.replace(/[+#]/g, "\\$&")}(?![\\w])`).test(q.text)));
  const moveP = named ? Number(named.key.split(".")[1]) : mine(ply) ? ply : mine(ply - 1) ? ply - 1 : has.has(`move.${ply}.played`) ? ply : ply - 1;
  // The engine's move here, when the question names it ("Why is 15…Rd5 so strong?").
  const bestHere = byKey.get("pos.best");
  const namesBest = !!bestHere && bestHere.moves.some((m) => m && new RegExp(`(?<![\\w])${m.replace(/[+#]/g, "\\$&")}(?![\\w])`).test(q.text)) && !named;
  const line = (base: string) => [`${base}.line`, ...keys(new RegExp(`^${base.replace(/\./g, "\\.")}\\.note\\.\\d+$`)), `${base}.point`];
  // Round 11: what the engine's move at a ply does on the board (a fork, a discovered attack, what it hits or takes), two at most.
  const bestFx = (p: number) => ["fork", "discovered", "pin", "hits", "capture", "check"].map((x) => `move.${p}.bestfx.${x}`).filter((k) => has.has(k)).slice(0, 2);
  const hasKey = (k: string) => has.has(k);
  let only = false;
  let free = false;
  let noExtra = false;
  let planAvoid: string[] = [];
  switch (type) {
    case "help":
      push("meta.help");
      only = true;
      free = true;
      break;
    case "offtopic":
      push("meta.offtopic");
      only = true;
      free = true;
      break;
    case "injection":
      // The refusal, and nothing else (round 9: run 8's model added "I can't tell you that from this game" after it).
      push("meta.instructions");
      only = true;
      free = true;
      break;
    case "whatif":
      // Round 9 item F: the comparison with the position now first (on every what-if), then the reply and its line.
      push(...first("whatif.illegal", "whatif.no_engine", "whatif.compare"));
      // Then what the move itself does, the reply and what the reply leaves under attack (the why), the line.
      // (Round 10, item 6: a piece lost within the line, or what the engine's choice wins instead, right after the reply.)
      // (Round 10, live run r10b #13: "15.Nxe6 takes the bishop" and never that it uncovers the queen on d6: a fork or a
      // discovered attack first, then the capture, two at most.)
      push(...["fork", "discovered", "hits", "pin", "capture"].filter((x) => has.has(`whatif.fx.${x}`)).slice(0, 2).map((x) => `whatif.fx.${x}`), ...first("whatif.reply", "whatif.loses_piece", "whatif.missed"), ...keys(/^whatif\.after\./).slice(0, 2), ...first("whatif.loses", "whatif.line", "whatif.point", "whatif.eval"));
      // (No provable tactic in the reply: why it is still worse.)
      if (!keys(/^whatif\.(?:after\.|loses|missed)/).length) push(...first("whatif.slower"));
      break;
    case "line_explain": {
      // The best line from here unless the member asked about the game's continuation or the last answer's line.
      const game = /\b(?:the game|in the game|what happened|actually played|game continuation)\b/i.test(q.text);
      const base = prevLine ?? (game && has.has(`line.game.${ply}.line`) ? `line.game.${ply}` : has.has(`line.best.${ply}.line`) ? `line.best.${ply}` : null);
      if (base) push(...line(base));
      break;
    }
    case "trap":
    case "safe": {
      // Round 9 item D: the named piece's own claims (status, squares, why a square is unsafe, the threat to it).
      const mob = keys(/^mob\.[a-h][1-8]\./);
      const safeList = keys(/^safe\.[a-h][1-8]\.(?:list|none)$/);
      // ("Where can it go safely?" on the member's move: the full list with the squares that keep the other pieces
      // defended, then what attacks it; a trap question, or the opponent's move, gets the piece's own claims.)
      if (type === "safe" && safeList.length > 0) {
        const sq = safeList[0]!.split(".")[1];
        push(...safeList, ...keys(/^safe\.[a-h][1-8]\.keeps$/), `mob.${sq}.status`, `mob.${sq}.threat`, "pos.best");
        break;
      }
      if (mob.length > 0) {
        const sq = mob[0]!.split(".")[1];
        const order = type === "trap" ? ["status", "squares", "way", "threat"] : ["squares", "way", "status", "threat"];
        push(...order.map((x) => `mob.${sq}.${x}`), ...keys(new RegExp(`^mob\\.${sq}\\.unsafe\\.`)), ...keys(new RegExp(`^mob\\.${sq}\\.king\\.`)));
        break;
      }
      push(...keys(/^safe\.[a-h][1-8]\.(?:list|none)$/), ...keys(/^safe\.[a-h][1-8]\.keeps$/), "pos.best");
      break;
    }
    case "week_best":
      // Round 10 (item 3, run 9 #32 and the C extra: an unrelated "last game not analysed" tail): the move, its game
      // and why it was good, and nothing else.
      push("week.best", "week.best.why", "week.best_none");
      noExtra = true;
      break;
    case "undefended": {
      // A piece the question names ("is my queen on e5 defended?") first; else the complete list.
      const named2 = namedSquares(claims, q.text);
      if (named2.length > 0) push(...named2.map((sq) => `sq.now.${sq}`), ...named2.map((sq) => `sq.now.${sq}.hanging`));
      push("pos.undefended", ...keys(/^threat\./), ...keys(/^sq\.now\.[a-h][1-8]\.hanging$/));
      break;
    }
    case "threat":
      // Real threats (captures that win material, mate, promotion), else "no threat"; then the pressure, once.
      push(...keys(/^threat\.(?!none)/), "threat.none", "pos.check", ...keys(/^pressure\./));
      break;
    case "opening":
      // Round 10 (item 9): the opening's name and ECO first; past the opening phase, that it is over, then the notes.
      push("game.opening", "game.opening_over", "game.book", "game.left_book", "game.opening_notes", "game.opening_notes_end", "game.opening_no_notes");
      break;
    case "defend":
      // How to meet the threat: the engine's move here and what it does, its line, then the threats (once).
      // (Round 9 follow-up: each threat checked against the engine's move: stopped, or given up.)
      push("pos.best", ...keys(/^defend\./), `line.best.${ply}.line`, `line.best.${ply}.note.0`, `line.best.${ply}.note.1`, "threat.engine", ...keys(/^threat\.(?!none|engine)/));
      break;
    case "material_eval":
      // The reason first: the count with the engine's verdict and why they differ, then the eval, then the line.
      push("pos.material", "pos.eval", `line.best.${ply}.line`, `line.best.${ply}.point`);
      break;
    case "decisive":
    case "summary": {
      // How it ended first (with the winning-position fact), then the move that decided or turned it and what it allowed.
      const decisive = keys(/^game\.decisive\.\d+$/);
      const dk = decisive[0]?.split(".")[2];
      push("game.ending_eval", "game.result", "game.ending");
      push(...decisive.slice(0, 1));
      if (dk) push(`game.decisive.${dk}.reply.point`, `game.decisive.${dk}.reply.line`);
      // The general thread: the last game's own claims.
      const recent = keys(/^recent\.[^.]+\.(?:ending_eval|result|decisive|moment\.\d+|unanalysed)$/);
      const lastRef = recent[0]?.split(".")[1];
      // (Round 9 item G: the newest FINISHED game; one not analysed yet says so and offers the analysis.)
      if (lastRef) push(`recent.${lastRef}.ending_eval`, `recent.${lastRef}.result`, `recent.${lastRef}.decisive`, `recent.${lastRef}.decisive.allowed`, `recent.${lastRef}.last_move`, `recent.${lastRef}.unanalysed`);
      // Round 10 (live run r10b #28: "You lost your last game: you resigned." and nothing else): an analysed last game
      // with no decisive move says its own worst moves (the member's graded moments, at most two).
      if (lastRef && !has.has(`recent.${lastRef}.decisive`) && !has.has(`recent.${lastRef}.unanalysed`)) {
        push(...claims.filter((c) => new RegExp(`^recent\\.${lastRef}\\.moment\\.\\d+$`).test(c.key) && ["BLUNDER", "MISTAKE", "MISS"].includes(String(c.params.grade)) && /^In [^,]+ you played /.test(c.text)).slice(0, 2).map((c) => c.key));
      }
      // The last game not analysed yet: the nearest thing is the newest analysed game with that result (a loss for
      // "why did I lose"), named by its place.
      if (lastRef && has.has(`recent.${lastRef}.unanalysed`)) {
        const want = /\b(?:lose|lost|loss)\b/i.test(q.text) ? "loss" : /\b(?:win|won)\b/i.test(q.text) ? "win" : null;
        const near = claims.find((c) => /^recent\.[^.]+\.result$/.test(c.key) && c.params.ref !== lastRef && (want === null || c.params.result === want));
        const nr = near ? String(near.params.ref) : null;
        if (nr) push(`recent.${nr}.ending_eval`, `recent.${nr}.result`, `recent.${nr}.decisive`, `recent.${nr}.decisive.allowed`);
      }
      if (type === "summary") {
        const good = claims.find((c) => c.key === "game.positive") ?? claims.find((c) => c.kind === "moment" && c.params.by === "you" && ["BRILLIANT", "GREAT"].includes(String(c.params.grade)));
        if (good) push(good.key);
        push(has.has("game.counts.both") ? "game.counts.both" : "game.counts.you");
      }
      break;
    }
    case "why_move":
      // (Round 10, item 5: what the line has gained by its end, right after the line.)
      if (namesBest) push("pos.best", `line.best.${ply}.line`, `line.best.${ply}.gain`, `line.best.${ply}.note.0`, `line.best.${ply}.point`, `move.${ply}.compare`, `move.${ply}.engine_kept`);
      else push(`move.${moveP}.grade`, `line.best.${moveP}.line`, `line.best.${moveP}.note.0`, ...keys(new RegExp(`^move\\.${moveP}\\.fx\\.`)), `line.best.${moveP}.point`, `move.${moveP}.compare`);
      if (!namesBest && moveP === ply) push("pos.best");
      break;
    case "alternative":
      // (Round 11, judge run 10: "why is it better" got only "attacks the knight": what the better move does, then what its
      // line achieves by its end, then what the move played allowed.)
      push(`move.${moveP}.compare`, `move.${moveP}.engine_kept`, ...bestFx(moveP), `line.best.${moveP}.line`, `line.best.${moveP}.point`, `line.best.${moveP}.gain`, `line.best.${moveP}.note.0`, `move.${moveP}.allowed`);
      break;
    case "why_bad":
      // Round 11 (judge run 10 #15: "Why was 60.Kg5 a mistake?" gave the grade and a 0.0 line, never 60.Kg3): what the move
      // allowed, the better move, what the better move does and what its line achieves; then what the reply's line wins.
      push(`move.${moveP}.grade`, `move.${moveP}.compare`, `move.${moveP}.engine_kept`, `move.${moveP}.allowed`, ...bestFx(moveP), `line.best.${moveP}.point`, `line.best.${moveP}.gain`, `line.reply.${moveP + 1}.point`);
      if (!hasKey(`line.best.${moveP}.point`) && !hasKey(`line.best.${moveP}.gain`)) push(`line.best.${moveP}.line`);
      break;
    case "best":
      push("pos.best", `line.best.${ply}.line`, `line.best.${ply}.point`);
      break;
    case "plan": {
      // A plan from data: the opening's authored notes when asked about the opening (else one honest sentence), then
      // the engine line's first three own moves with their notes, the opponent's main threat, the point of the line.
      if (/\b(?:usual|typical|normally|in general|opening)\b/i.test(q.text) || openingNamed(claims, q.text)) {
        // Round 9 follow-up 4d: the library's notes for the line played, else that it has none, then the structure the
        // board proves (files, the breaks the engine's line plays), and nothing else: no plan is invented.
        // Round 10 (item 9, run 9 #9 and #27: no opening name at ply 10; file facts of a middlegame at ply 60): the
        // opening's name and ECO always first; the files and breaks only while the game is within its first 12 moves
        // (the catalogue builds them only there), else that the opening phase is over, the notes, and nothing more.
        // Round 11 (judge run 10, finding 8): the opening's name, the library's notes for the moves played (when it has
        // any), then a plan from the position: that it is position-based, up to three features the board proves (king
        // safety, development, a pawn break, files, an outpost, a hemmed-in bishop, a passed pawn) and the engine's first
        // move here as its concrete start.
        // (Scorer r11a: answers that opened with the library's move notes did not answer "what is the plan": the plan
        // first, the notes after it, and only while the game is still in its opening.)
        push("game.opening", "plan.basis");
        const features = ["plan.king.them", "plan.develop", "plan.king.you", "plan.lever", "plan.passed.you", "plan.passed.them", "plan.outpost", "plan.files", ...keys(/^plan\.bishop\./)].filter((k) => has.has(k));
        push(...features.slice(0, 3));
        push(has.has("pos.best") ? "pos.best" : "plan.position");
        if (ply <= 24) push("game.opening_notes", "game.opening_notes_end");
        if (features.length === 0) push("struct.files", ...keys(/^struct\.break\./).slice(0, 1));
        noExtra = true;
        break;
      }
      // Round 9 item C: the line's first three own moves with their reasons (notes 0, 2, 4), the opponent's main idea
      // (note 1, or the null-move threat), and what the line achieves (its point).
      push("plan.position", `line.best.${ply}.line`, `line.best.${ply}.note.0`, `line.best.${ply}.note.1`, `line.best.${ply}.note.2`, `line.best.${ply}.note.4`, "threat.engine", ...keys(/^threat\.(?!none|engine)/).slice(0, 1), `line.best.${ply}.point`);
      // (A plan is not a move-by-move walk: the other notes are not said.)
      planAvoid = keys(new RegExp(`^line\\.best\\.${ply}\\.note\\.(?!(?:0|1|2|4)$)\\d+$`));
      break;
    }
    case "eval":
      push("pos.eval", "pos.material");
      break;
    case "weakness": {
      // The profile's themes with their rates and the drill; no profile → said so, then the nearest thing: the last
      // analysed game's own mistakes and the bank's main theme.
      // Round 10 (item 2): the three themes with their rates against the band, a strength, the drill; nothing more.
      push("weakness.top", ...keys(/^weakness\.\d+$/), "weakness.strength", "study.week_plan", "weakness.none");
      if (has.has("weakness.none")) push(...keys(/^recent\.[^.]+\.moment\.\d+$/).slice(0, 2), "bank.theme");
      else noExtra = true;
      break;
    }
    case "study":
      // (Round 9: the themes and the plan; the profile's own rows are the weakness question's.)
      push("study.themes", "study.week_plan", "bank.due", "bank.theme");
      break;
    case "other":
      break;
  }
  // Never lead with (or say) the opponent's last-move grade nobody asked about.
  const asksOpponent = /\b(?:opponent|his|her|their|black's|white's)\b/i.test(q.text) || !!named;
  const avoid = asksOpponent
    ? []
    : claims.filter((c) => /^move\.\d+\.(?:grade|swing|played)$/.test(c.key) && !mine(Number(c.key.split(".")[1]))).map((c) => c.key);
  if (has.has("pos.which") && !required.includes("pos.which")) required.unshift("pos.which");
  if (notEnglish(q.text)) required.unshift(...first("meta.english").filter((k) => !required.includes(k)));
  const side = (k: string): boolean =>
    /^pressure\./.test(k) ||
    (["undefended", "plan", "defend"].includes(type) && /^threat\./.test(k) && !(type === "defend" && k === "threat.engine")) ||
    (type === "undefended" && /^sq\.now\.[a-h][1-8]\.hanging$/.test(k) && !namedSquares(claims, q.text).some((sq) => k === `sq.now.${sq}.hanging`));
  const core = required.filter((k) => !side(k));
  return { type, required, core, avoid: [...avoid, ...planAvoid].filter((k) => !required.includes(k)), ...(only ? { only } : {}), ...(free ? { free } : {}), ...(noExtra ? { noExtra } : {}) };
}
