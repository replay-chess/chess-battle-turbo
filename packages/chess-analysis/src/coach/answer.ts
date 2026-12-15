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
  ids: string[];
  lead: string | null;
  joiner: string | null;
  checks: Check[];
}

/** A problem with one item (for the regenerate message and the logs; never shown). */
export interface ItemProblem {
  index: number;
  kind: "unreadable" | "unknown_claim" | "chess_in_say" | "repeat" | "limit" | "backstop";
  detail: string;
}

/** Words that join two claims inside one sentence (lower case, no closing punctuation). */
const JOINER_RE = /^(?:and|but|while|and\s+then|then|whereas|yet)$/i;
const NO_COMMA_JOINER_RE = /^(?:and\s+then)$/i;

/** A lead that is a bare conjunction takes no comma ("But after 12.Bf4 …", not "But, after …"). */
const CONJUNCTION_LEAD_RE = /^(?:and|but|or|yet|then|because|since|while|although|though)$/i;

/** Composes one sentence from a lead, one or two claims and a joiner. */
export function compose(lead: string | null, claims: readonly Claim[], joiner: string | null): string {
  const first = claims[0];
  if (!first) return "";
  let body = lead ? claimBody(first.text) : first.text.replace(/[.]\s*$/, "");
  if (claims[1]) {
    const j = joiner ?? "and";
    // The second claim's "After 20.Nb5," is dropped when the first one starts with the same words.
    const same = /^(After|Before) [^,]+, /.exec(first.text)?.[0];
    const second = same && claims[1].text.startsWith(same) ? claims[1].text.slice(same.length) : claims[1].text;
    body = `${body}${NO_COMMA_JOINER_RE.test(j) ? "" : ","} ${j} ${claimBody(second)}`;
  }
  if (!lead) return sentence(body);
  const l = lead.trim().replace(/^(and|but|or|yet|then),$/i, "$1");
  const sep = /[,:;—–-]$/.test(l) || CONJUNCTION_LEAD_RE.test(l) ? " " : l.split(/\s+/).length <= 3 ? ", " : " ";
  return sentence(`${l}${sep}${body}`);
}

type Pending = { lead: string | null; intro: string | null; claims: Claim[]; joiner: string | null; ids: string[] };

/**
 * Items → sentences, in order, as soon as each is settled. A sentence is settled when the next item cannot extend it
 * (a lead, a standalone connective, a claim without a joiner before it) or the answer ends. A standalone connective
 * sentence ("Good question.") is shown only before a claim sentence; a lead or joiner whose claim never comes is
 * dropped. Every sentence passes the verifier on the catalogue's scope before it is returned; a joined one that does
 * not is returned as its claims alone (each passed when the catalogue was built), and a claim that still fails is
 * dropped with a `backstop` problem (a catalogue bug: tests assert it never happens).
 */
export class AnswerRenderer {
  private readonly byId: Map<string, Claim>;
  private readonly shownKeys = new Set<string>();
  private pending: Pending | null = null;
  private index = -1;
  private count = 0;
  readonly problems: ItemProblem[] = [];
  /** Claims accepted (ids), in order. */
  readonly accepted: string[] = [];

  constructor(
    private readonly catalogue: Catalogue,
    private readonly opts: { scope?: VerifyScope; maxSentences?: number } = {},
  ) {
    this.byId = new Map(catalogue.claims.map((c) => [c.id, c]));
  }

  /** The number of sentences returned so far. */
  get sentences(): number {
    return this.count;
  }

  /** One raw item (as `ItemStream` returns it) → the sentences it settles. */
  push(raw: unknown): RenderedSentence[] {
    this.index += 1;
    const i = this.index;
    if (i >= ANSWER_LIMITS.items) {
      this.problems.push({ index: i, kind: "limit", detail: "too many items" });
      return [];
    }
    const items = readItems(raw);
    if (items.length === 0) {
      this.problems.push({ index: i, kind: "unreadable", detail: JSON.stringify(raw ?? null).slice(0, 80) });
      return [];
    }
    const out: RenderedSentence[] = [];
    for (const item of items) out.push(...("say" in item ? this.pushSay(i, item.say) : this.pushClaim(i, item.claim)));
    return out;
  }

  /** The answer ended: the sentence still open (if it has a claim). */
  flush(): RenderedSentence[] {
    const p = this.pending;
    this.pending = null;
    return p && p.claims.length > 0 ? this.emit(p) : [];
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
    // A joiner with no claim before it ("While after 20…Bxe4, …") would start a sentence with a dangling conjunction.
    if (/^(?:while|whereas|yet)$/i.test(bare) && !(this.pending && this.pending.claims.length > 0)) {
      this.problems.push({ index: i, kind: "chess_in_say", detail: "orphan joiner" });
      return out;
    }
    // Anything else ends the open sentence and leads the next one.
    if (this.pending && this.pending.claims.length > 0) out.push(...this.emit(this.pending));
    const standalone = /[.!?]$/.test(say);
    const keep = this.pending && this.pending.claims.length === 0 ? this.pending : null;
    this.pending = {
      lead: standalone ? (keep?.lead ?? null) : say,
      intro: standalone ? say : (keep?.intro ?? null),
      claims: [],
      joiner: null,
      ids: [],
    };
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
    if (this.shownKeys.has(claim.key) || this.pending?.claims.some((c) => c.key === claim.key)) {
      this.problems.push({ index: i, kind: "repeat", detail: id });
      return [];
    }
    this.accepted.push(id);
    const out: RenderedSentence[] = [];
    if (this.pending && this.pending.claims.length === 1 && this.pending.joiner) {
      this.pending.claims.push(claim);
      this.pending.ids.push(id);
      const p = this.pending;
      this.pending = null;
      return this.emit(p);
    }
    if (this.pending && this.pending.claims.length > 0) {
      out.push(...this.emit(this.pending));
      this.pending = null;
    }
    const lead = this.pending?.lead ?? null;
    const intro = this.pending?.intro ?? null;
    this.pending = { lead, intro, claims: [claim], joiner: null, ids: [id] };
    return out;
  }

  private emit(p: Pending): RenderedSentence[] {
    const max = this.opts.maxSentences ?? ANSWER_LIMITS.sentences;
    const out: RenderedSentence[] = [];
    const tryOne = (lead: string | null, claims: Claim[], joiner: string | null): RenderedSentence | null => {
      const text = compose(lead, claims, joiner);
      const r = verifySentence(text, this.opts.scope ?? this.catalogue.verifyScope);
      if (!r.ok) return null;
      return { text, keys: claims.map((c) => c.key), ids: claims.map((c) => c.id), lead, joiner: claims.length > 1 ? joiner : null, checks: r.checks };
    };
    const candidates: RenderedSentence[] = [];
    const whole = tryOne(p.lead, p.claims, p.joiner);
    if (whole) candidates.push(whole);
    else {
      // The joined (or led) sentence did not pass: each claim on its own, without connectives.
      for (const c of p.claims) {
        const alone = tryOne(null, [c], null);
        if (alone) candidates.push(alone);
        else this.problems.push({ index: this.index, kind: "backstop", detail: c.key });
      }
    }
    if (candidates.length > 0 && p.intro) {
      const introText = sentence(p.intro);
      if (this.count + candidates.length < max) out.push({ text: introText, keys: [], ids: [], lead: p.intro, joiner: null, checks: [] });
    }
    out.push(...candidates);
    const room = Math.max(0, max - this.count);
    const kept = out.slice(0, room);
    if (kept.length < out.length) this.problems.push({ index: this.index, kind: "limit", detail: "sentence cap" });
    for (const s of kept) for (const k of s.keys) this.shownKeys.add(k);
    this.count += kept.length;
    return kept;
  }
}

/** Renders a whole item list at once (replays, the worker, tests). */
export function renderAnswer(catalogue: Catalogue, raw: readonly unknown[], opts: { scope?: VerifyScope; maxSentences?: number } = {}): { sentences: RenderedSentence[]; problems: ItemProblem[] } {
  const r = new AnswerRenderer(catalogue, opts);
  const sentences: RenderedSentence[] = [];
  for (const item of raw) sentences.push(...r.push(item));
  sentences.push(...r.flush());
  return { sentences, problems: r.problems };
}

/**
 * The stored assembly of a sentence (`a` on the stored sentence): the claim keys and the connectives, so a replay can
 * rebuild the catalogue and render the same sentence again. Null for a connective-only sentence.
 */
export type StoredAssembly = { k: string[]; l?: string; j?: string };

export function assemblyOf(s: RenderedSentence): StoredAssembly | null {
  if (s.keys.length === 0) return null;
  return { k: s.keys, ...(s.lead ? { l: s.lead } : {}), ...(s.joiner ? { j: s.joiner } : {}) };
}

/** Re-renders a stored sentence from a rebuilt catalogue: null when a key is gone or the sentence does not pass. */
export function rerender(catalogue: Catalogue, a: StoredAssembly, scope?: VerifyScope): RenderedSentence | null {
  const claims = a.k.map((k) => catalogue.claims.find((c) => c.key === k));
  if (claims.some((c) => !c) || claims.length === 0) return null;
  const list = claims as Claim[];
  const lead = a.l && !connectiveProblem(a.l) ? a.l : null;
  const joiner = a.j && !connectiveProblem(a.j) ? a.j : null;
  const text = compose(lead, list, joiner);
  const r = verifySentence(text, scope ?? catalogue.verifyScope);
  if (!r.ok) return null;
  return { text, keys: a.k, ids: list.map((c) => c.id), lead, joiner, checks: r.checks };
}
