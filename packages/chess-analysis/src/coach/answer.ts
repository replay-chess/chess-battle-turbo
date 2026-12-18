// The coach's answer contract (coach-catalogue): the model no longer writes chess prose. It answers with JSON (OpenRouter
// structured output, `ANSWER_JSON_SCHEMA`): an ordered list of items, each a claim reference `{claim: "t4"}` from the
// turn's catalogue (claims.ts) or a connective `{say: "So,"}` of plain words with no chess token in it. The server
// validates every item and renders the answer sentence by sentence from the claims' canonical texts and the accepted
// connectives, so every chess assertion the member reads is a server fact by construction.
//
//   ItemStream       incremental JSON reader: each item as soon as its object closes in the stream
//   connectiveProblem the connective check (reuses the verifier's claim extractor: anything it would read as a claim, or a
//                    chess word it cannot read, fails)
//   AnswerRenderer   items → sentences: a lead ("So," / "No:") and up to two claims joined by one joiner ("and", "but",
//                    "because"); each rendered sentence goes through the verifier once more (the backstop), and a
//                    joined sentence that does not pass is rendered as its claims alone
//
// Pure: chess.js only (through the verifier).

import { extractClaims, type Claims } from "../verify/extract";
import { verifySentence, type Check, type VerifyScope } from "../verify/index";
import { claimBody, sentence, type Catalogue, type Claim } from "./claims";

/* ------------------------------------------------------------------------------------------------------------ */
/* The model's output                                                                                           */
/* ------------------------------------------------------------------------------------------------------------ */

/** `response_format.json_schema.name`. */
export const ANSWER_SCHEMA_NAME = "coach_answer";

/**
 * The structured-output schema (strict): `{"items": [{"claim": "t4", "say": null}, {"claim": null, "say": "So,"}]}`.
 * Both properties are required and nullable (strict mode wants every property required); exactly one is set.
 */
export const ANSWER_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["items"],
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["claim", "say"],
        properties: {
          claim: { type: ["string", "null"], description: "The id of one claim from the catalogue, e.g. \"t4\"; null for a connective." },
          say: { type: ["string", "null"], description: "A few plain connecting words with no chess in them, e.g. \"So,\"; null for a claim." },
        },
      },
    },
  },
};

export type AnswerItem = { claim: string } | { say: string };

/** Limits of one answer (the stored message caps 12 sentences). */
export const ANSWER_LIMITS = { items: 32, sayChars: 80, sentences: 12, claimsPerSentence: 2 } as const;

/** One raw item as the model wrote it → an item, or null (neither set, wrong types). */
export function readItem(raw: unknown): AnswerItem | null {
  const list = readItems(raw);
  return list.length === 1 ? (list[0] as AnswerItem) : null;
}

/**
 * One raw item → its items in order. Models often put a connective and its claim in one object
 * (`{"claim": "t4", "say": "So,"}`): read as the connective, then the claim. Neither set (or wrong types) → none.
 */
export function readItems(raw: unknown): AnswerItem[] {
  if (!raw || typeof raw !== "object") return [];
  const o = raw as Record<string, unknown>;
  const claim = typeof o.claim === "string" && o.claim.trim() ? o.claim.trim() : null;
  const say = typeof o.say === "string" && o.say.trim() ? o.say.replace(/\s+/g, " ").trim() : null;
  return [...(say ? [{ say }] : []), ...(claim ? [{ claim }] : [])];
}

/**
 * Reads the items of an answer while it streams: `push(delta)` returns the raw objects completed by it, in order. It
 * looks for the `items` array and returns each `{…}` inside it as soon as its closing brace arrives (strings and escapes
 * respected). A model without structured output may wrap the JSON in a code fence or prose: anything before the first
 * `{"items"` is skipped. `done()` tells whether the array has closed.
 */
export class ItemStream {
  private buf = "";
  private pos = 0;
  private inArray = false;
  private closed = false;
  private depth = 0;
  private inString = false;
  private escaped = false;
  private start = -1;

  push(delta: string): unknown[] {
    this.buf += delta;
    const out: unknown[] = [];
    while (this.pos < this.buf.length && !this.closed) {
      if (!this.inArray) {
        const m = /"items"\s*:\s*\[/.exec(this.buf.slice(this.pos));
        if (!m) {
          // Keep a tail long enough to hold a split `"items": [`.
          this.pos = Math.max(this.pos, this.buf.length - 16);
          break;
        }
        this.pos += m.index + m[0].length;
        this.inArray = true;
        continue;
      }
      const ch = this.buf[this.pos] as string;
      this.pos += 1;
      if (this.inString) {
        if (this.escaped) this.escaped = false;
        else if (ch === "\\") this.escaped = true;
        else if (ch === '"') this.inString = false;
        continue;
      }
      if (ch === '"') {
        this.inString = true;
        continue;
      }
      if (ch === "{") {
        if (this.depth === 0) this.start = this.pos - 1;
        this.depth += 1;
      } else if (ch === "}") {
        this.depth -= 1;
        if (this.depth === 0 && this.start >= 0) {
          try {
            out.push(JSON.parse(this.buf.slice(this.start, this.pos)));
          } catch {
            out.push(null);
          }
          this.start = -1;
        }
      } else if (ch === "]" && this.depth === 0) {
        this.closed = true;
      }
    }
    return out;
  }

  done(): boolean {
    return this.closed;
  }

  /** True once the `items` array has started (the model is answering in the contract's shape). */
  started(): boolean {
    return this.inArray;
  }
}

/** Parses a whole answer text (non-streaming callers): the items in order, or null when there is no items array. */
export function readAnswer(text: string): unknown[] | null {
  const s = new ItemStream();
  const items = s.push(text);
  return s.started() ? items : null;
}

/* ------------------------------------------------------------------------------------------------------------ */
/* The connective check                                                                                         */
/* ------------------------------------------------------------------------------------------------------------ */

/**
 * Chess words the extractor may not turn into a claim on their own (a word without its piece or square is "V12
 * unreadable"): a connective holding any of them fails. Generous on purpose: a connective needs none of them.
 */
const CHESS_WORD_RE = new RegExp(
  String.raw`\b(?:` +
    [
      "kings?", "queens?", "rooks?", "bishops?", "knights?", "pawns?", "pieces?", "material", "exchanges?", "trades?", "traded", "trading",
      "checks?", "checking", "checkmates?", "mated?", "mating", "stalemates?", "pins?", "pinned", "pinning", "unpin\\w*", "forks?", "forked", "forking",
      "skewers?", "skewered", "discovered", "discovery", "x-?rays?", "zwischenzug", "deflect\\w*", "decoy\\w*", "overload\\w*", "sacrific\\w*", "sac", "gambit\\w*",
      "threat\\w*", "threaten\\w*", "attack\\w*", "defen[cs]\\w*", "defend\\w*", "protect\\w*", "guard\\w*", "hang\\w*", "loose", "undefended", "en\\s+prise",
      "captur\\w*", "takes?", "took", "taking", "recaptur\\w*", "wins?", "winning", "won", "loses?", "losing", "lost", "drawn?", "draws?",
      "blunder\\w*", "mistakes?", "inaccura\\w*", "miss(?:es|ed)?", "brilliant", "excellent", "best", "book", "forced", "only\\s+move", "great\\s+move", "good\\s+move",
      "better", "worse", "equal", "level", "advantage\\w*", "edge", "up", "down", "ahead", "behind", "pawns?'?\\s*worth",
      "evaluation\\w*", "eval\\w*", "engine\\w*", "centipawns?", "line", "lines", "variation\\w*", "continuation\\w*", "move\\s+\\d+", "mov(?:e|es|ed|ing)",
      "castl\\w*", "promot\\w*", "en\\s+passant", "files?", "ranks?", "diagonals?", "squares?", "centre", "center", "kingside", "queenside", "endgame\\w*", "ending",
      "openings?", "middlegame", "tempo", "initiative", "resign\\w*", "abandon\\w*", "flag\\w*", "timeout", "on\\s+time", "clock",
      "white", "black", "opponent'?s?", "tactic\\w*", "combination\\w*", "plan\\w*", "theory", "debut", "development", "develop\\w*", "mate",
    ].join("|") +
    String.raw`)\b`,
  "i",
);

/** Ends with a preposition, an article or a possessive: it was cut where a chess word stood. */
const DANGLING_RE = /\b(?:for|to|of|about|with|on|in|at|from|by|into|the|a|an|your|my|his|her|their|its|is|are|was|were|be|been|has|have|had|means|shows|says|played|did|made|got|went|keeps?|kept|leaves?|left|gives?|gave)\s*[,:;—–-]?$/i;
/** The vocabulary of connectives: function words and the few others a lead or joiner needs. */
const CONNECTIVE_WORDS: ReadonlySet<string> = new Set(
  (
    "a an the and but or nor yet while whereas then also too still even though although however instead anyway " +
    "yes no not in short brief sum summary simply put plainly first second third next finally lastly last " +
    "here is are was were be it this that these those there what which who how where when " +
    "to of on at by for with from into about as for answer answers question questions your you i i'm i've me my we us our " +
    "good great fair right okay ok well now note fact indeed actually really clearly overall all one more thing things " +
    "point points key main way important importantly besides moreover further furthermore addition additionally " +
    "meanwhile otherwise either both other side hand case words let look looking see seen quick quickly short " +
    "story long more less most least only just again earlier above below following top come comes"
  ).split(" "),
);
/** Words that make a reason of two claims. */
const CAUSAL_RE = /\b(?:because|since|so|therefore|thus|hence|why|as\s+a\s+result|meaning|means|due|consequently|reason|caused?|leads?|led)\b/i;

/** A token that looks like notation even where the extractor would not read it: a square, a SAN, a move number. */
const NOTATION_RE = /(?<![A-Za-z])(?:[a-h][1-8]|[KQRBN][a-h1-8x]|O-O|0-0)(?![A-Za-z])|\d|[+#=]|[♔-♟]/;

/** The parts of the extractor's output that mean "a claim was read" (everything except the text itself). */
function readsAnyClaim(c: Claims): string | null {
  for (const [key, value] of Object.entries(c)) {
    if (key === "text" || key === "after") continue;
    if (Array.isArray(value) && value.length > 0) return key;
  }
  return c.after !== null ? "after" : null;
}

/**
 * Why a connective is refused, or null when it is plain words: too long, notation, any claim the verifier's extractor
 * reads in it, or a chess word (the extractor's unreadable kind included). Also refused: quotes, links, brackets.
 */
export function connectiveProblem(text: string): string | null {
  const t = text.trim();
  if (!t || !/[A-Za-z]/.test(t)) return "empty";
  // (Live r8d: a lead ". Also," made the sentence ". Also, your most common mistake …".)
  if (/^[^A-Za-z]/.test(t)) return "punctuation first";
  if (t.length > ANSWER_LIMITS.sayChars) return "too long";
  if (/[<>[\]{}"`]|https?:|www\.|@/.test(t)) return "markup or link";
  if (NOTATION_RE.test(t)) return "notation";
  const word = CHESS_WORD_RE.exec(t);
  if (word) return `chess word "${word[0]}"`;
  // No causal links: "X because Y" joins two true claims into a reason the server never computed.
  if (CAUSAL_RE.test(t)) return "causal";
  // No verdicts: "Yes:" / "No:" before a claim is an answer the server never computed (and the model gets its polarity
  // wrong: "Yes: your pawn on e4 is attacked" to "is my pawn safe?"). The claims answer by themselves.
  if (/\b(?:yes|no|not|nope|yeah|right|wrong|correct|true|false|exactly|indeed)\b/i.test(t)) return "verdict";
  // A lead that needs an object it does not have ("As for,", "the key moment was", "Which keeps,"): it would dangle.
  if (DANGLING_RE.test(t) || /^(?:which|who|whose|that|where)\b/i.test(t)) return "dangling";
  // Only plain connecting words: anything else (an instruction echoed from the question, a request) is refused.
  if (/\?/.test(t)) return "question";
  const outside = t.toLowerCase().replace(/[^a-z' -]/g, " ").split(/[\s-]+/).filter((w) => w && !CONNECTIVE_WORDS.has(w.replace(/'s$/, "")));
  if (outside.length > 0) return `not a connecting word "${outside[0]}"`;
  if (t.split(/\s+/).length > 6) return "too many words";
  const read = readsAnyClaim(extractClaims(t));
  if (read) return `reads as a claim (${read})`;
  return null;
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Rendering                                                                                                    */
/* ------------------------------------------------------------------------------------------------------------ */

/** One rendered sentence: the text, the claims (keys) it is built from, the connectives used, the verifier's checks. */
export interface RenderedSentence {
  text: string;
  keys: string[];
  /** Per key: 1 when the claim was said in its short form. */
  forms?: number[];
  ids: string[];
  lead: string | null;
  joiner: string | null;
  checks: Check[];
}

/** A problem with one item (for the regenerate message and the logs; never shown). */
export interface ItemProblem {
  index: number;
  kind: "unreadable" | "unknown_claim" | "chess_in_say" | "repeat" | "limit" | "backstop" | "composer";
  detail: string;
}

/** Words that join two claims inside one sentence (lower case, no closing punctuation). */
const JOINER_RE = /^(?:and|but|while|and\s+then|then|whereas|yet)$/i;
const NO_COMMA_JOINER_RE = /^(?:and\s+then)$/i;

/** A lead that is a bare conjunction takes no comma ("But after 12.Bf4 …", not "But, after …"). */
const CONJUNCTION_LEAD_RE = /^(?:and|but|or|yet|then|because|since|while|although|though)$/i;

/** The opening words two claims share when they are a frame ("In this game "), else null. */
function sharedFrame(a: string, b: string): string | null {
  const m = /^(?:In|Along|At|From|On|During) [^,]*?(?= (?:you|your|the|it|there|material)\b)/.exec(a);
  if (!m) return null;
  const frame = m[0];
  return frame.split(" ").length >= 2 && b.startsWith(`${frame} `) ? frame : null;
}

/** Composes one sentence from a lead, one or two claims and a joiner. */
export function compose(lead: string | null, claims: readonly Claim[], joiner: string | null): string {
  const first = claims[0];
  if (!first) return "";
  let body = lead ? claimBody(first.text) : first.text.replace(/[.]\s*$/, "");
  if (claims[1]) {
    const j = joiner ?? "and";
    // The second claim's "After 20.Nb5," is dropped when the first one starts with the same words.
    const same = /^(After|Before) [^,]+, /.exec(first.text)?.[0];
    let second = same && claims[1].text.startsWith(same) ? claims[1].text.slice(same.length) : claims[1].text;
    // A shared frame is said once ("In this game you made …, and your opponent made …": dev two-player pass).
    const frame = sharedFrame(first.text, second);
    if (frame) second = second.slice(frame.length).trimStart();
    // A move the first claim named is "it" in the second ("Your 11.Nf1 was the best move, and after it …").
    const named = /^[Aa]fter (\d+(?:\.|…)[^\s,]+),? /.exec(second);
    if (named && first.text.includes(named[1] as string)) second = `after it ${second.slice(named[0].length)}`;
    body = `${body}${NO_COMMA_JOINER_RE.test(j) ? "" : ","} ${j} ${claimBody(second)}`;
  }
  if (!lead) return sentence(body);
  const l = lead.trim().replace(/^(and|but|or|yet|then),$/i, "$1");
  const sep = /[,:;—–-]$/.test(l) || CONJUNCTION_LEAD_RE.test(l) ? " " : l.split(/\s+/).length <= 3 ? ", " : " ";
  return sentence(`${l}${sep}${body}`);
}

type Pending = { lead: string | null; claims: Claim[]; joiner: string | null; ids: string[]; server?: boolean };

/* Connectives by what they mean (Round 7, the composer): a word that claims a relation is used only where the claims
 * have it. */
/** Contrast: only between server-marked contrasting claims (played vs the engine's choice, before vs after). */
const CONTRAST_RE = /^(?:but|yet|whereas|however|instead|still|though|although|even though|even so|on the other hand|by contrast|in contrast|while|despite that|nevertheless|nonetheless)\b/i;
/** Time: only when the second claim is about a later move. */
const TIME_RE = /^(?:then|and then|after that|next|afterwards|later|later on|finally)\b/i;
/** Addition: never the first words of an answer ("Another theme …", "Also, …"). */
const ADDITIVE_RE = /^(?:also|another|too|again|and|plus|besides|moreover|furthermore|additionally|in addition|as well|meanwhile|on top of that|what is more)\b/i;

/** Claims that frame the answer (which position it is about, the language): never its lead, never a repeat. */
const FRAME_KEYS: ReadonlySet<string> = new Set(["pos.which", "meta.english"]);

/** The "can't tell" claims: never after the answer said something. */
const CANT_TELL: ReadonlySet<string> = new Set(["meta.unknown", "meta.more", "meta.plan"]);

/** Two claims that contrast: the same move, seen from two sides the server marked (played/engine, before/after). */
export function contrasts(a: Claim | null | undefined, b: Claim | null | undefined): boolean {
  if (!a?.facet || !b?.facet) return false;
  const [fa, pa] = a.facet.split(":");
  const [fb, pb] = b.facet.split(":");
  if (pa !== pb || fa === fb) return false;
  const pair = new Set([fa, fb]);
  return (pair.has("played") && pair.has("engine")) || (pair.has("before") && pair.has("after")) || (pair.has("after") && pair.has("engine"));
}

/** The second claim is about a later move than the first. */
export function follows(a: Claim | null | undefined, b: Claim | null | undefined): boolean {
  return a?.ply !== undefined && b?.ply !== undefined && b.ply > a.ply;
}

const SAN_TOKEN_RE = /(?:\d+(?:\.|…|\.\.\.))?(?:O-O(?:-O)?|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h][1-8](?:=[QRBN])?|[a-h][1-8](?:=[QRBN])?)[+#]?/g;

/** The quoted lines of a text: runs of three moves or more within one clause, move numbers dropped. */
export function sanRuns(text: string): string[] {
  return text
    .split(/[,.;:](?:\s|$)/)
    .map((part) => part.match(SAN_TOKEN_RE) ?? [])
    .filter((r) => r.length >= 3)
    .map((r) => r.map((x) => x.replace(/^\d+(?:\.|…|\.\.\.)/, "")).join(" "));
}

/** Word n-grams of a text (lower case, notation kept). */
export function ngrams(text: string, n: number): string[] {
  const w = text.toLowerCase().replace(/[^a-z0-9…+#=.' -]/g, " ").replace(/\.(?=\s|$)/g, " ").split(/\s+/).filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i + n <= w.length; i++) out.push(w.slice(i, i + n).join(" "));
  return out;
}

/**
 * Round 10 (item 4, run 9: 68% of answers free of repetition; "+6.0" three times in #26, the same attack twice in #6):
 * what a sentence asserts, as atoms a reader would recognise when said again:
 *   run:<moves>   a quoted line (three moves or more);
 *   rel:<a>><b>   "the X on a attacks … on b" / "… on b is attacked by the X on a";
 *   def:<a>><b>   "… on b … defended by your X on a";
 *   ng:<words>    six words in a row that name a square or a move;
 *   ev:<number>   an evaluation ("+6.0 for White", "M2 for White").
 * Shared by the composer (no claim twice in an answer, none from the last two answers but the direct answer's lead)
 * and the eval's automatic repetition check (scripts/coach/real-eval).
 */
export function repetitionAtoms(text: string): string[] {
  const out = new Set<string>();
  for (const r of sanRuns(text)) out.add(`run:${r}`);
  const t = text.replace(/[’]/g, "'");
  for (const m of t.matchAll(/\bon ([a-h][1-8])(?:,[^,.;]*?,)? (?:now )?attacks? (?:(?:your|the|your opponent's) )?(?:\w+ )?(?:\w+ )?on ([a-h][1-8])/g)) out.add(`rel:${m[1]}>${m[2]}`);
  // Round 11 (judge run 10 #4: "14.Nh4 attacks the queen on g6" said twice, once as "your knight on h4 attacks …"): the
  // same relation named through the move ("<move> attacks/forks …"), every target of the clause; a trade, a pin and a
  // capture by its move, whatever the wording ("trades the bishops" / "the bishops are traded"; "pins your pawn on f2" /
  // "your pawn on f2, is pinned"; "14…Qxg3, which takes" / "Then 14…Qxg3 takes").
  const targetsOf = (seg: string) => [...seg.split(/,? and (?:is )?defended|, which|; | but |: /)[0]!.matchAll(/\bon ([a-h][1-8])/g)].map((x) => x[1] as string);
  for (const m of t.matchAll(/\d+(?:\.|…)(?:O-O|(?:[KQRBN][a-h]?[1-8]?x?|[a-h]x)?([a-h][1-8])(?:=[QRBN])?[+#]?),? (?:which |now )?(?:attacks|forks|hits) ([^.;]*)/g)) {
    if (m[1]) for (const to of targetsOf(m[2] as string)) out.add(`rel:${m[1]}>${to}`);
  }
  for (const m of t.matchAll(/\bon ([a-h][1-8])(?:,[^,.;]*?,)? (?:now )?attacks? ([^.;]*)/g)) for (const to of targetsOf(m[2] as string)) out.add(`rel:${m[1]}>${to}`);
  for (const m of t.matchAll(/\btrades? (?:off )?the (queens|rooks|bishops|knights)(?: and the (queens|rooks|bishops|knights))?/g)) for (const x of [m[1], m[2]]) if (x) out.add(`trade:${x}`);
  for (const m of t.matchAll(/\bthe (queens|rooks|bishops|knights)(?: and (?:the )?(queens|rooks|bishops|knights))? are traded/g)) for (const x of [m[1], m[2]]) if (x) out.add(`trade:${x}`);
  for (const m of t.matchAll(/\bpins? (?:your|the|your opponent's) \w+ on ([a-h][1-8])/g)) out.add(`pin:${m[1]}`);
  for (const m of t.matchAll(/\bon ([a-h][1-8]),? (?:is|was|would be) (?:still )?pinned/g)) out.add(`pin:${m[1]}`);
  for (const m of t.matchAll(/(\d+(?:\.|…)[KQRBNa-h][^\s,]*),? (?:which )?takes\b/g)) out.add(`take:${m[1]!.replace(/[+#]$/, "")}`);
  // (Round 11, scorer r11a: "… which ends in checkmate" and "52…Qa1# is checkmate" in one answer.)
  if (/\b(?:ends in checkmate|is checkmate)\b/.test(t)) out.add("mate:line");
  for (const m of t.matchAll(/\bon ([a-h][1-8]) (?:is|are|was|were|would be) (?:still )?attacked by (?:(?:your|the|your opponent's) )?\w+ on ([a-h][1-8])/g)) out.add(`rel:${m[2]}>${m[1]}`);
  for (const m of t.matchAll(/\bon ([a-h][1-8])\b[^.;]*?\bdefended (?:only )?by (?:(?:your|the|your opponent's) )?\w+ on ([a-h][1-8])/g)) out.add(`def:${m[2]}>${m[1]}`);
  const NOTATION = /(?:^|\s)(?:[a-h][1-8]|\d+(?:\.|…)\S+|[KQRBN][a-h1-8x]\S*|O-O)/;
  for (const g of ngrams(t, 6)) if (NOTATION.test(` ${g}`)) out.add(`ng:${g}`);
  for (const m of t.matchAll(/([+−-]?\d+\.\d|M\d+) for (?:White|Black)/g)) out.add(`ev:${m[1]!.replace("−", "-")}`);
  return [...out];
}

/** The atoms of a sentence that make it a repeat of earlier ones (evaluations alone only for an eval-only sentence). */
export function repeatedAtoms(text: string, seen: ReadonlySet<string>): string[] {
  const atoms = repetitionAtoms(text);
  const content = atoms.filter((a) => !a.startsWith("ev:"));
  const hit = content.filter((a) => seen.has(a));
  if (hit.length > 0) return hit;
  // A sentence whose only assertion is an evaluation already said ("You are winning: the engine rates it +6.0 for
  // White." after "… though the engine rates it +6.0 for White").
  if (content.filter((a) => !a.startsWith("ng:")).length === 0) {
    const ev = atoms.filter((a) => a.startsWith("ev:"));
    // (Round 11: a sentence that names a move says more than the eval: "The engine preferred 19.Rxf5, which kept it at …".)
    if (ev.length > 0 && ev.every((a) => seen.has(a)) && !/\b(?:after|before|if|would)\b/i.test(text) && !/\d+(?:\.|…)(?:O-O|[KQRBNa-h])/.test(text)) return ev;
  }
  return [];
}

/**
 * Items → sentences, in order, as soon as each is settled. The SERVER composes (Round 7): the model picks claims and
 * plain connecting words; the composer decides what is said and how.
 * - The question's required claims (`opts.required`, from `routeQuestion`) are said first, in the route's order,
 *   before anything the model picked (the direct answer first); the model's picks follow.
 * - A claim whose every assertion (`facts`) an earlier sentence made is not said again; a claim about a line or a
 *   move already named is said in its short form ("In that line, after 11.Nxe5, material is level").
 * - A lead-in never stands alone (a standalone "Good question." is dropped); an answer never starts with an additive
 *   word ("Another …", "Also, …") or a bare conjunction; "but"/"yet"/"whereas"/"instead" only between contrasting
 *   claims, "then" only towards a later move; each lead-in once per answer; "Instead" never before a claim that says
 *   "instead"; a lead whose words the claim repeats ("Here, your best move here …") is dropped.
 * - A claim about how the game ended is never joined to a claim about an earlier move; quoted authored text (opening
 *   notes) is never joined and is not re-verified (owner-curated; `quoted`).
 * Every other sentence passes the verifier on the catalogue's scope before it is returned; a joined one that does not
 * is returned as its claims alone, and a claim that still fails is dropped with a `backstop` problem.
 */
export class AnswerRenderer {
  private readonly byId: Map<string, Claim>;
  private readonly byKey: Map<string, Claim>;
  private readonly shownKeys = new Set<string>();
  private readonly asserted = new Set<string>();
  private readonly leadsUsed = new Set<string>();
  private readonly shownText: string[] = [];
  /** The text of the last sentence that quoted a line (what "that line" refers to). */
  private lastQuote: string | null = null;
  private lastClaim: Claim | null = null;
  private pending: Pending | null = null;
  private index = -1;
  private count = 0;
  private started = false;
  private readonly required: string[];
  readonly problems: ItemProblem[] = [];
  /** Claims accepted (ids), in order. */
  readonly accepted: string[] = [];

  constructor(
    private readonly catalogue: Catalogue,
    private readonly opts: {
      scope?: VerifyScope;
      maxSentences?: number;
      required?: readonly string[];
      eager?: boolean;
      /** Claim keys never said (route.avoid: the opponent's last-move grade nobody asked about). */
      avoid?: readonly string[];
      /** Claim keys the thread's last two answers said: not restated unless it is the direct answer (round 8). */
      recent?: readonly string[];
      /** Round 10 (item 4): the sentences of the thread's last two answers (their atoms are not said again). */
      recentText?: readonly string[];
      /**
       * Round 11 (judge run 10, threat question 5 → 2: the explanation was dropped because an earlier answer of the
       * thread had said it): the required claims that ARE the direct answer (`Route.core`). The no-repeat rules never
       * remove them; only side remarks are shortened. Default: the first required claim only (round 10).
       */
      core?: readonly string[];
    } = {},
  ) {
    for (const x of opts.recentText ?? []) for (const a of repetitionAtoms(x)) this.recentAtoms.add(a);
    this.byId = new Map(catalogue.claims.map((c) => [c.id, c]));
    this.byKey = new Map(catalogue.claims.map((c) => [c.key, c]));
    // (A required claim the last two answers said is referenced by them, not said again, unless it is the direct answer.)
    const recent = new Set(opts.recent ?? []);
    // Round 9 item H (run 8 #25, #34/#37, #38): what the last two answers asserted, by fact, not only by key: a claim
    // that says only that again is not restated (unless it is the direct answer).
    for (const k of recent) if (!k.startsWith("whatif.")) for (const f of this.byKey.get(k)?.facts ?? []) this.recentFacts.add(f);
    const stale = (k: string) => {
      const c = this.byKey.get(k);
      const f = c?.facts ?? [];
      // (A what-if's keys name a different move every time: "whatif.reply" of another what-if is not a repeat, and a
      // piece's own claims answer each question about it.)
      // (Round 9 follow-up: a piece's claims said in the last two answers are not repeated either; its way out is new.)
      if (k.startsWith("whatif.")) return false;
      return recent.has(k) || (f.length > 0 && f.every((x) => this.recentFacts.has(x)) && !k.startsWith("line."));
    };
    // (Round 10, item 2: the direct answer's lead is the first required claim the catalogue HAS: run 9's weakness answer
    // lost its first theme, and the second one, no longer first in the list, was then dropped as said before.)
    const lead = (opts.required ?? []).find((k) => this.byKey.has(k) && !FRAME_KEYS.has(k));
    this.leadKey = lead ?? null;
    for (const k of opts.core ?? []) this.core.add(k);
    if (lead) this.core.add(lead);
    this.required = (opts.required ?? []).filter((k) => this.byKey.has(k) && (this.core.has(k) || FRAME_KEYS.has(k) || !stale(k)));
  }
  /** Round 11: the direct answer's claims (exempt from the cross-answer no-repeat rules). */
  private readonly core = new Set<string>();
  private readonly recentFacts = new Set<string>();
  /** Round 10 (item 4): the atoms of the last two answers, and of this answer's sentences so far. */
  private readonly recentAtoms = new Set<string>();
  private readonly ownAtoms = new Set<string>();
  /** The direct answer's lead claim (exempt from the cross-answer check, once). */
  private readonly leadKey: string | null;
  private leadSaid = false;

  /** The number of sentences returned so far. */
  get sentences(): number {
    return this.count;
  }

  /**
   * The direct answer: every required claim, in the route's order, before the model's own claims (live run r7a: the
   * model's picks interleaved with them quoted a line before the line itself); [] when there are none. Streaming, it is
   * said with the model's first usable claim; `eager` (whole lists) says it at once.
   */
  start(): RenderedSentence[] {
    if (this.started) return [];
    this.started = true;
    const out: RenderedSentence[] = [];
    for (const k of this.required) {
      const c = this.byKey.get(k) as Claim;
      if (this.shownKeys.has(k) || this.redundant(c)) continue;
      out.push(...this.emit({ lead: null, claims: [c], joiner: null, ids: [c.id], server: true }));
    }
    return out;
  }

  /** One raw item (as `ItemStream` returns it) → the sentences it settles. */
  push(raw: unknown): RenderedSentence[] {
    const out: RenderedSentence[] = this.opts.eager ? this.start() : [];
    this.index += 1;
    const i = this.index;
    if (i >= ANSWER_LIMITS.items) {
      this.problems.push({ index: i, kind: "limit", detail: "too many items" });
      return out;
    }
    const items = readItems(raw);
    if (items.length === 0) {
      this.problems.push({ index: i, kind: "unreadable", detail: JSON.stringify(raw ?? null).slice(0, 80) });
      return out;
    }
    for (const item of items) out.push(...("say" in item ? this.pushSay(i, item.say) : this.pushClaim(i, item.claim)));
    return out;
  }

  /**
   * The model finished normally having added nothing usable and with no problem at all (live runs r7f–h: told that
   * the server says the <said> claims, it sometimes answers `{"items": []}`): the server's direct answer. An answer
   * with refused items still regenerates (`start` is not called), as does a refusal or a cut answer (not finished).
   */
  finishedQuietly(): RenderedSentence[] {
    if (this.started || this.problems.length > 0) return [];
    return this.start();
  }

  /** The answer ended: the sentence still open (if it has a claim). (The required claims came with `start`.) */
  flush(): RenderedSentence[] {
    const out = this.opts.eager ? this.start() : [];
    const p = this.pending;
    this.pending = null;
    if (p && p.claims.length > 0) out.push(...this.emit(p));
    return out;
  }

  private saidSomething(): boolean {
    for (const k of this.shownKeys) if (!k.startsWith("meta.")) return true;
    return false;
  }

  /** Every assertion of the claim was already made. */
  private redundant(c: Claim): boolean {
    const facts = c.facts ?? [c.key];
    const open = new Set((this.pending?.claims ?? []).flatMap((x) => x.facts ?? [x.key]));
    return facts.length > 0 && facts.every((f) => this.asserted.has(f) || open.has(f));
  }

  /** A run of six words, or a quoted line of three moves or more, an earlier sentence said (repetition to a reader). */
  private repeats(text: string, others: readonly string[] = this.shownText): boolean {
    const seen = new Set(others.flatMap((t) => ngrams(t, 6)));
    if (ngrams(text, 6).some((g) => seen.has(g))) return true;
    // (A quote that starts the same way as one already said repeats it: "22.d7 Nxe5 23.Nxe5 Bf4" after the whole line.)
    const lines = others.flatMap(sanRuns);
    return sanRuns(text).some((r) => lines.some((x) => x.startsWith(r) || r.startsWith(x)));
  }

  private pushSay(i: number, say: string): RenderedSentence[] {
    const problem = connectiveProblem(say);
    if (problem) {
      this.problems.push({ index: i, kind: "chess_in_say", detail: problem });
      // A connective that fails takes nothing else with it; an open joiner or lead stays as it was.
      return [];
    }
    const out: RenderedSentence[] = [];
    const bare = say.replace(/[,]$/, "").trim();
    if (this.pending && this.pending.claims.length === 1 && !this.pending.joiner && JOINER_RE.test(bare)) {
      this.pending.joiner = bare.toLowerCase();
      return out;
    }
    // A joiner with no claim before it ("While after 20…Bxe4, …"; or "and" after a claim the composer dropped) would
    // start a sentence with a dangling conjunction.
    if ((/^(?:while|whereas|yet)$/i.test(bare) || (JOINER_RE.test(bare) && say.trim() === say.trim().toLowerCase())) && !(this.pending && this.pending.claims.length > 0)) {
      this.problems.push({ index: i, kind: "composer", detail: "orphan joiner" });
      return out;
    }
    // A standalone sentence ("Good question.") is a lead-in with nothing to lead: never shown.
    if (/[.!?]$/.test(say)) {
      this.problems.push({ index: i, kind: "composer", detail: "standalone lead-in" });
      return out;
    }
    // Anything else ends the open sentence and leads the next one.
    if (this.pending && this.pending.claims.length > 0) out.push(...this.emit(this.pending));
    this.pending = { lead: say, claims: [], joiner: null, ids: [] };
    return out;
  }

  private pushClaim(i: number, id: string): RenderedSentence[] {
    const claim = this.byId.get(id);
    if (!claim) {
      this.problems.push({ index: i, kind: "unknown_claim", detail: id.slice(0, 20) });
      // The claim's own lead goes with it; an open sentence stays open.
      if (this.pending && this.pending.claims.length === 0) this.pending = null;
      if (this.pending) this.pending.joiner = null;
      return [];
    }
    // Round 8: a claim the route says not to say, or one the last two answers said (cross-answer de-duplication).
    const fresh = claim.key.startsWith("whatif.");
    const restated = !fresh && (claim.facts ?? []).length > 0 && (claim.facts ?? []).every((f) => this.recentFacts.has(f)) && !claim.key.startsWith("line.");
    if ((this.opts.avoid ?? []).includes(claim.key) || (((!fresh && (this.opts.recent ?? []).includes(claim.key)) || restated) && !this.core.has(claim.key))) {
      this.problems.push({ index: i, kind: "repeat", detail: `avoid: ${claim.key}` });
      if (this.pending && this.pending.claims.length === 0) this.pending = null;
      if (this.pending) this.pending.joiner = null;
      return [];
    }
    // "I can't tell you (more about) that" once the answer said something: it contradicts the answer (run 5 Q9, Q33).
    if (CANT_TELL.has(claim.key) && (this.saidSomething() || this.pending?.claims.some((c) => c.kind !== "meta"))) {
      this.problems.push({ index: i, kind: "composer", detail: "can't-tell after an answer" });
      if (this.pending && this.pending.claims.length === 0) this.pending = null;
      return [];
    }
    if (this.shownKeys.has(claim.key) || this.pending?.claims.some((c) => c.key === claim.key) || this.redundant(claim)) {
      this.problems.push({ index: i, kind: "repeat", detail: id });
      if (this.pending && this.pending.claims.length === 0) this.pending = null;
      if (this.pending) this.pending.joiner = null;
      return [];
    }
    // The required claims come with the model's first usable claim (not before: an answer the model refused, or one
    // with no usable item, still regenerates or falls back as it did); the model's own claim follows them.
    const out: RenderedSentence[] = [];
    if (!this.started) {
      out.push(...this.start());
      // (Live run r7n: a first "I can't tell you more" came after the direct answer it then contradicted.)
      if (this.shownKeys.has(claim.key) || this.redundant(claim) || (CANT_TELL.has(claim.key) && this.saidSomething())) {
        this.problems.push({ index: i, kind: "repeat", detail: id });
        if (this.pending && this.pending.claims.length === 0) this.pending = null;
        return out;
      }
    }
    this.accepted.push(id);
    if (this.pending && this.pending.claims.length === 1 && this.pending.joiner) {
      this.pending.claims.push(claim);
      this.pending.ids.push(id);
      const p = this.pending;
      this.pending = null;
      return [...out, ...this.emit(p)];
    }
    if (this.pending && this.pending.claims.length > 0) {
      out.push(...this.emit(this.pending));
      this.pending = null;
    }
    const lead = this.pending?.lead ?? null;
    this.pending = { lead, claims: [claim], joiner: null, ids: [id] };
    return out;
  }

  /** The lead-in as the composer allows it here, or null. */
  private allowedLead(lead: string | null, first: Claim): string | null {
    if (!lead) return null;
    const l = lead.trim().replace(/[,:;—–-]+$/, "").trim();
    const norm = l.toLowerCase();
    const why = (() => {
      if (!l) return "empty";
      if (this.leadsUsed.has(norm)) return "lead used twice";
      if (this.count === 0 && (ADDITIVE_RE.test(l) || CONTRAST_RE.test(l) || TIME_RE.test(l) || CONJUNCTION_LEAD_RE.test(l))) return "answer opens with a connective";
      // (Live r8h: "First, you are winning …" as the sixth sentence.)
      if (this.count > 0 && /^(?:first|firstly|to begin|to start|first of all)\b/i.test(l)) return "an opening word mid-answer";
      if (CONTRAST_RE.test(l) && !contrasts(this.lastClaim, first)) return "contrast without contrasting claims";
      if (/^instead\b/i.test(l) && /\binstead\b/i.test(first.text)) return "instead twice";
      if (TIME_RE.test(l) && !follows(this.lastClaim, first)) return "time word without a later move";
      if (first.end && this.lastClaim && this.lastClaim.ply !== undefined && !this.lastClaim.end && (TIME_RE.test(l) || ADDITIVE_RE.test(l))) return "ending tied to a move";
      const words = norm.split(/\s+/).filter((w) => w.length > 2);
      const body = first.text.toLowerCase();
      if (words.some((w) => new RegExp(`\\b${w}\\b`).test(body))) return "lead repeats the claim's words";
      return null;
    })();
    if (why) {
      this.problems.push({ index: this.index, kind: "composer", detail: why });
      return null;
    }
    return lead;
  }

  /** The joiner as the composer allows it between two claims: null = say them apart. */
  private allowedJoiner(j: string | null, a: Claim, b: Claim): string | null | false {
    if (a.quoted || b.quoted) return false;
    // Each move of a line in its own sentence ("move by move").
    if (a.kind === "move_note" || b.kind === "move_note") return false;
    // A claim that refers to a point in the question is never joined to another (r7k: "that point" read as the line's).
    if (a.kind === "question_move" || b.kind === "question_move") return false;
    if (!!a.end !== !!b.end) return false;
    const word = (j ?? "and").toLowerCase();
    if (/^(?:but|yet|whereas|while)$/.test(word) && !contrasts(a, b)) return "and";
    if (/^(?:then|and then)$/.test(word) && !follows(a, b)) return "and";
    return word;
  }

  /** The claim's text here: the short form when what it refers to was just said. */
  /**
   * Round 8 (run 6: "After 14…Qxd6" three times in one answer, "+5.4" three times): a position frame an earlier sentence
   * of the answer opened with is not said again, and an evaluation already said is not repeated in brackets. Each
   * trimmed form is used only when it passes the verifier (the caller tries the forms in order).
   */
  private trimmed(c: Claim, prevText: string | null = null): Claim[] {
    const said = [...this.shownText, ...(prevText ? [prevText] : [])];
    let text = c.text;
    const frame = /^((?:After [^,]{2,30}|In your (?:last|previous) game|In this game), )/.exec(text)?.[1];
    if (frame && said.some((t) => t.startsWith(frame))) text = text.slice(frame.length).replace(/^./, (x) => x.toUpperCase());
    const nums = [...text.matchAll(/ \(([+−-]?\d+\.\d|M\d+) for (?:White|Black)\)/g)];
    for (const n of nums) if (said.some((t) => t.includes(`${n[1]} for `))) text = text.replace(n[0], "");
    return text === c.text ? [] : [{ ...c, text }];
  }

  private formOf(c: Claim, prev: Claim | null = null): Claim[] {
    return [...this.formOf0(c, prev).flatMap((x) => [...this.trimmed(x, prev?.text ?? null), x])];
  }

  private formOf0(c: Claim, prev: Claim | null = null): Claim[] {
    const last = prev ?? this.lastClaim;
    // (Several short forms, each with its own anchor: the one whose anchor holds.)
    for (const sf of c.shorts ?? []) if (sf.anchor.startsWith("last:") && !!last && sf.anchor.slice(5).split("|").includes(last.key)) return [{ ...c, text: sf.text }, c];
    if (!c.short || !c.anchor) return [c];
    if (c.anchor.startsWith("seq:")) {
      // A note in sequence: its line was said in this answer, and no later note of that line yet.
      const [, key, idx] = /^seq:(.+):(\d+)$/.exec(c.anchor) ?? [];
      const lineSaid = this.shownKeys.has(`${key}.line`) || prev?.key === `${key}.line`;
      const later = [...this.shownKeys].some((k) => k.startsWith(`${key}.note.`) && Number(k.split(".").pop()) > Number(idx));
      return lineSaid && !later ? [{ ...c, text: c.short }, c] : [c];
    }
    const said = c.anchor.startsWith("fact:")
      ? this.asserted.has(c.anchor.slice(5)) || (!!prev && (prev.facts ?? []).includes(c.anchor.slice(5)))
      : c.anchor.startsWith("last:")
        ? !!last && c.anchor.slice(5).split("|").includes(last.key)
        : (!!this.lastQuote && this.lastQuote.includes(c.anchor)) || (!!prev && prev.text.includes(c.anchor));
    return said ? [{ ...c, text: c.short }, c] : [c];
  }

  private verify(text: string, claims: readonly Claim[]): Check[] | null {
    if (claims.some((c) => c.quoted)) return [];
    const base = this.opts.scope ?? this.catalogue.verifyScope;
    // (Round 11: a claim about a game where the member had the other colour is read with that colour.)
    const uc = claims.find((c) => c.userColor)?.userColor;
    if (uc && claims.some((c) => c.userColor !== uc)) return null;
    const r = verifySentence(text, uc ? { ...base, userColor: uc } : base);
    return r.ok ? r.checks : null;
  }

  private emit(p: Pending): RenderedSentence[] {
    const max = this.opts.maxSentences ?? ANSWER_LIMITS.sentences;
    // Room for the required claims still to come: the model's sentences never crowd them out.
    const owed = p.server ? 0 : this.required.filter((k) => !this.shownKeys.has(k) && !p.claims.some((c) => c.key === k)).length;
    if (this.count >= max - owed) {
      this.problems.push({ index: this.index, kind: "limit", detail: "sentence cap" });
      return [];
    }
    const lead = p.claims[0]?.quoted ? null : this.allowedLead(p.lead, p.claims[0] as Claim);
    const tryOne = (lead2: string | null, claims: Claim[], joiner: string | null, before: Claim | null = null): RenderedSentence | null => {
      // Each claim in its short form when it may have one, else in full.
      const forms = claims.map((c, k) => this.formOf(c, k > 0 ? (claims[k - 1] as Claim) : before));
      const combos: Claim[][] = forms.length === 1 ? (forms[0] as Claim[]).map((x) => [x]) : (forms[0] as Claim[]).flatMap((x) => (forms[1] as Claim[]).map((y) => [x, y]));
      for (const combo of combos) {
        // A short form that opens with its own connective ("Then 23.Nxe5 …", "Of those squares, …") takes no lead, and
        // one that refers back ("…, including that one") takes no additive one ("Also, … including that one").
        const short0 = (combo[0] as Claim).text !== (claims[0] as Claim).text;
        const ownLead = /^(?:then|in that line|of those|at the end of that line|before it|that was)\b/i.test((combo[0] as Claim).text) || (short0 && !!lead2 && ADDITIVE_RE.test(lead2));
        const text = compose(ownLead ? null : lead2, combo, joiner);
        const checks = this.verify(text, combo);
        const forms = combo.map((x, k) => (x.text !== (claims[k] as Claim).text ? 1 : 0));
        if (checks) return { text, keys: claims.map((c) => c.key), ids: claims.map((c) => c.id), lead: lead2, joiner: claims.length > 1 ? joiner : null, checks, ...(forms.some(Boolean) ? { forms } : {}) };
      }
      return null;
    };
    const candidates: RenderedSentence[] = [];
    let joined: RenderedSentence | null = null;
    if (p.claims.length === 2) {
      const j = this.allowedJoiner(p.joiner, p.claims[0] as Claim, p.claims[1] as Claim);
      if (j !== false) joined = tryOne(lead, p.claims, j);
    } else joined = tryOne(lead, p.claims, p.joiner);
    if (joined) candidates.push(joined);
    else {
      // The joined (or led) sentence did not pass, or may not be joined: each claim on its own, without connectives
      // (the lead stays with the first when it passes with it).
      p.claims.forEach((c, k) => {
        const alone = (k === 0 && lead ? tryOne(lead, [c], null) : null) ?? tryOne(null, [c], null, k > 0 ? (p.claims[0] as Claim) : null);
        if (alone) candidates.push(alone);
        else this.problems.push({ index: this.index, kind: "backstop", detail: c.key });
      });
    }
    // Say less rather than repeat: a sentence the model chose that repeats six words of an earlier one (or a joined
    // sentence whose two halves share six words) is said apart, and a part that still repeats is dropped (a required
    // claim is always said).
    const fresh: RenderedSentence[] = [];
    for (const s of candidates) {
      const inner = s.keys.length === 2 && (() => {
        const a = new Set(ngrams((p.claims[0] as Claim).text, 6));
        return ngrams((p.claims[1] as Claim).text, 6).some((g) => a.has(g));
      })();
      if (!inner && (p.server || !this.repeats(s.text, [...this.shownText, ...fresh.map((x) => x.text)]))) {
        fresh.push(s);
        continue;
      }
      // Said apart in order; the second may refer back to the first only when the first was kept.
      let keptFirst = false;
      const claimsOf = s.keys.length === 2 ? p.claims : [];
      const parts = s.keys.length === 2 ? claimsOf.map((_, k) => k) : [-1];
      for (const k of parts) {
        const part = k < 0 ? s : ((k === 0 && s.lead ? tryOne(s.lead, [claimsOf[0] as Claim], null) : null) ?? tryOne(null, [claimsOf[k] as Claim], null, k > 0 && keptFirst ? (claimsOf[0] as Claim) : null));
        if (!part) continue;
        const rep = this.repeats(part.text, [...this.shownText, ...fresh.map((x) => x.text)]);
        if (!rep || p.server || part.keys.some((kk) => this.required.includes(kk))) {
          fresh.push(part);
          if (k === 0) keptFirst = true;
        } else this.problems.push({ index: this.index, kind: "repeat", detail: `six words: ${part.keys.join("+")}` });
      }
    }
    candidates.length = 0;
    // Round 10 (item 4): no claim twice in one answer, and nothing the last two answers asserted, server claims
    // included; only the direct answer's lead claim is exempt (once) from the cross-answer check, and a sentence that
    // repeats only an evaluation is said without it when it has a form that does.
    for (const s0 of fresh) {
      let s1: RenderedSentence = s0;
      const isLead = (!this.leadSaid && this.leadKey !== null && s0.keys.includes(this.leadKey)) || s0.keys.some((k) => this.core.has(k));
      // (Claims that answer this question about a move or piece — a what-if, whether the recommended move meets each
      // threat, a piece's own squares — are new even where they name an attack the last answer named.)
      const own = s0.keys.every((k) => /^(?:whatif|defend|mob|safe)\./.test(k));
      const seen = new Set([...this.ownAtoms, ...(isLead || own ? [] : this.recentAtoms)]);
      if (repeatedAtoms(s0.text, seen).length > 0) {
        this.problems.push({ index: this.index, kind: "repeat", detail: `atoms: ${s0.keys.join("+")}` });
        continue;
      }
      // An evaluation this answer already gave is not given again inside a sentence that says something new.
      const evs = repetitionAtoms(s0.text).filter((a) => a.startsWith("ev:"));
      if (evs.some((a) => this.ownAtoms.has(a)) && s0.keys.every((k) => !this.byKey.get(k)?.quoted)) {
        const stripped = s0.text
          // (Round 11: only a line's trailing ", about X"; "it would be about +2.8" or "kept it at about +0.4" keep theirs.)
          .replace(/, (?:about|roughly) [+−-]?\d+\.\d for (?:White|Black)(?=[.;,])/g, "")
          .replace(/ \([+−-]?\d+\.\d for (?:White|Black)\)/g, "")
          .replace(/,? though the engine rates it [+−-]?\d+\.\d for (?:White|Black)(?=[.:;])/g, "");
        if (stripped !== s0.text) {
          const chk = verifySentence(stripped, this.opts.scope ?? this.catalogue.verifyScope);
          if (chk.ok) s1 = { ...s0, text: stripped, checks: chk.checks };
        }
      }
      if (isLead) this.leadSaid = true;
      candidates.push(s1);
      for (const a of repetitionAtoms(s1.text)) this.ownAtoms.add(a);
    }
    const room = Math.max(0, max - this.count);
    const kept = candidates.slice(0, room);
    if (kept.length < candidates.length) this.problems.push({ index: this.index, kind: "limit", detail: "sentence cap" });
    for (const s of kept) {
      if (s.lead) this.leadsUsed.add(s.lead.trim().replace(/[,:;—–-]+$/, "").trim().toLowerCase());
      for (const k of s.keys) {
        this.shownKeys.add(k);
        const c = this.byKey.get(k);
        if (!c) continue;
        for (const f of c.facts ?? [c.key]) this.asserted.add(f);
        this.lastClaim = c;
        if (c.kind === "line") this.lastQuote = s.text;
      }
      this.shownText.push(s.text);
    }
    this.count += kept.length;
    return kept;
  }
}

/** Renders a whole item list at once (replays, the worker, tests). */
export function renderAnswer(
  catalogue: Catalogue,
  raw: readonly unknown[],
  opts: { scope?: VerifyScope; maxSentences?: number; required?: readonly string[]; eager?: boolean; avoid?: readonly string[]; recent?: readonly string[]; recentText?: readonly string[]; core?: readonly string[] } = {},
): { sentences: RenderedSentence[]; problems: ItemProblem[] } {
  // (Whole lists: the required claims are said even with no model item: code answers, the review's server text.)
  const r = new AnswerRenderer(catalogue, { eager: true, ...opts });
  const sentences: RenderedSentence[] = [];
  for (const item of raw) sentences.push(...r.push(item));
  sentences.push(...r.flush());
  return { sentences, problems: r.problems };
}

/**
 * The stored assembly of a sentence (`a` on the stored sentence): the claim keys and the connectives, so a replay can
 * rebuild the catalogue and render the same sentence again. Null for a connective-only sentence.
 */
export type StoredAssembly = { k: string[]; l?: string; j?: string; s?: number[] };

export function assemblyOf(s: RenderedSentence): StoredAssembly | null {
  if (s.keys.length === 0) return null;
  return { k: s.keys, ...(s.lead ? { l: s.lead } : {}), ...(s.joiner ? { j: s.joiner } : {}), ...(s.forms ? { s: s.forms } : {}) };
}

/** Re-renders a stored sentence from a rebuilt catalogue: null when a key is gone or the sentence does not pass. */
export function rerender(catalogue: Catalogue, a: StoredAssembly, scope?: VerifyScope, storedText?: string): RenderedSentence | null {
  const claims = a.k.map((k) => catalogue.claims.find((c) => c.key === k));
  if (claims.some((c) => !c) || claims.length === 0) return null;
  // Round 8: the sentence as it was shown (its short or trimmed form depended on the sentences before it) when it still
  // passes today's verifier; else re-rendered from its claims.
  // (Its words must come from the claims and connectives it was built from: "(stale text)" is not that sentence.)
  const pool = new Set(
    [...(claims as Claim[]).flatMap((c) => [c.text, c.short ?? "", ...(c.shorts ?? []).map((x) => x.text)]), a.l ?? "", a.j ?? "", "it then before after"]
      .join(" ")
      .toLowerCase()
      .match(/[a-z']+/g) ?? [],
  );
  const own = (storedText ?? "").toLowerCase().match(/[a-z']+/g) ?? [];
  if (storedText && own.length > 0 && own.every((w) => pool.has(w))) {
    const quoted = (claims as Claim[]).some((c) => c.quoted);
    const r0 = quoted ? null : verifySentence(storedText, scope ?? catalogue.verifyScope);
    if (quoted || r0?.ok) return { text: storedText, keys: a.k, ids: (claims as Claim[]).map((c) => c.id), lead: a.l ?? null, joiner: a.j ?? null, checks: r0?.ok ? r0.checks : [], ...(a.s ? { forms: a.s } : {}) };
  }
  const list = (claims as Claim[]).map((c, i) => (a.s?.[i] === 1 && c.short ? { ...c, text: c.short } : c));
  const lead = a.l && !connectiveProblem(a.l) ? a.l : null;
  const joiner = a.j && !connectiveProblem(a.j) ? a.j : null;
  const text = compose(lead, list, joiner);
  if (list.some((c) => c.quoted)) return { text, keys: a.k, ids: list.map((c) => c.id), lead, joiner, checks: [], ...(a.s ? { forms: a.s } : {}) };
  const r = verifySentence(text, scope ?? catalogue.verifyScope);
  if (!r.ok) return null;
  return { text, keys: a.k, ids: list.map((c) => c.id), lead, joiner, checks: r.checks, ...(a.s ? { forms: a.s } : {}) };
}
