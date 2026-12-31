// Sentence splitter for streamed coach text (phase-07 plan §8.10). Only a complete sentence can be verified (D1), so
// the ask pipeline pushes each text delta in and gets back the sentences that are complete; `flush()` returns the
// rest when the stream ends.
//
// A boundary is ".", "!" or "?" (optionally followed by closing quotes or a bracket), then whitespace, then an
// uppercase letter, a digit, an opening quote or bracket; or the end of the stream; or a blank line. Not boundaries:
// a move number ("19. Rxf5", "18... Bg3"), a decimal ("+2.7"), the abbreviations e.g., i.e., vs., etc., approx.,
// cf., and an ellipsis inside or after a SAN ("18…Bg3"). "+2.7." at the end of a sentence splits after the final dot.
// "Move 19. Black …" is a boundary (the number belongs to the word "move", not to a SAN), and so is a number followed
// by a word that is not a move ("a forced mate in 5. You lose …", P3's why template).
//
// A sentence is at most SENTENCE_MAX characters: a longer one is split at its last comma inside the limit (then at
// its last space, then hard). Sentences are trimmed and empty ones dropped.
//
// Pure: no clock.

/** Contract `Sentence.t` / SSE `sentence.text` maximum. */
export const SENTENCE_MAX = 400;

const ABBREVIATION_RE = /(?:^|[\s(])(?:e\.g|i\.e|vs|etc|approx|cf|no|nos|fig|ca)\.$/i;
const MOVE_NUMBER_RE = /(?:^|[\s(])\d{1,3}\.$/;
const MOVE_WORD_NUMBER_RE = /\bmoves?\s+\d{1,3}\.$/i;
/** The word after a move number is a move: a piece SAN or castling (pawn moves start lower case: never a boundary). */
const SAN_WORD_RE = /^(?:\.\.\.|…)?(?:O-O(?:-O)?|[KQRBN][a-h]?[1-8]?x?[a-h][1-8])(?:=?[QRBN])?[+#]?[!?]*(?![A-Za-z0-9])/;
const CLOSERS = new Set(['"', "'", "”", "’", ")", "]"]);
const OPENERS_RE = /[A-Z0-9"“'‘([À-ÖØ-Þ]/;

type Scan = { kind: "boundary"; end: number; next: number } | { kind: "wait" } | { kind: "none" };

/** Looks for the first boundary in `buf` at or after `from`; `final` = no more text will come. */
function scan(buf: string, from: number, final: boolean): Scan {
  for (let i = from; i < buf.length; i++) {
    const ch = buf[i] as string;
    if (ch === "\n" && buf[i + 1] === "\n") {
      let k = i;
      while (k < buf.length && /\s/.test(buf[k] as string)) k++;
      return { kind: "boundary", end: i, next: k };
    }
    if (ch !== "." && ch !== "!" && ch !== "?") continue;
    // A run of dots: an ellipsis ("...") is never a boundary; neither is a dot followed by a non-space (decimals,
    // "e.g", "19.Rxf5").
    if (ch === ".") {
      let run = i;
      while (buf[run + 1] === ".") run++;
      if (run - i >= 2) {
        i = run;
        continue;
      }
      const head = buf.slice(0, i + 1);
      if (ABBREVIATION_RE.test(head)) continue;
      if (MOVE_NUMBER_RE.test(head) && !MOVE_WORD_NUMBER_RE.test(head)) {
        if (!/\s/.test(buf[i + 1] ?? " ")) continue; // "19.Rxf5"
        let k = i + 1;
        while (k < buf.length && /\s/.test(buf[k] as string)) k++;
        const word = /^\S*/.exec(buf.slice(k))?.[0] ?? "";
        // Streaming: the next word is not complete yet ("in 5. R" may become "Rxf5" or "Rook").
        if (!final && k + word.length >= buf.length) return { kind: "wait" };
        if (word === "" || SAN_WORD_RE.test(word)) continue;
      }
    }
    let j = i + 1;
    while (j < buf.length && CLOSERS.has(buf[j] as string)) j++;
    if (j >= buf.length) {
      if (final) return { kind: "boundary", end: j, next: j };
      return { kind: "wait" };
    }
    if (!/\s/.test(buf[j] as string)) continue;
    let k = j;
    while (k < buf.length && /\s/.test(buf[k] as string)) k++;
    if (k >= buf.length) {
      if (final) return { kind: "boundary", end: j, next: k };
      return { kind: "wait" };
    }
    if (OPENERS_RE.test(buf[k] as string)) return { kind: "boundary", end: j, next: k };
  }
  return { kind: "none" };
}

/** Splits one over-long sentence into pieces of at most SENTENCE_MAX characters. */
/** Where to cut text longer than SENTENCE_MAX: after its last comma inside the limit, else its last space, else hard. */
function cutAt(text: string): number {
  const head = text.slice(0, SENTENCE_MAX);
  const comma = head.lastIndexOf(",") + 1;
  if (comma > 0) return comma;
  const space = head.lastIndexOf(" ");
  return space > 0 ? space : SENTENCE_MAX;
}

export function forceSplit(sentence: string): string[] {
  const out: string[] = [];
  let rest = sentence.trim();
  while (rest.length > SENTENCE_MAX) {
    const cut = cutAt(rest);
    const part = rest.slice(0, cut).trim();
    if (part) out.push(part);
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/** Streaming splitter: `push(delta)` returns the sentences completed by the delta; `flush()` the remainder. */
export class SentenceSplitter {
  private buf = "";

  /** Adds streamed text; returns every sentence that is now complete (trimmed, non-empty, ≤ SENTENCE_MAX). */
  push(delta: string): string[] {
    this.buf += delta;
    return this.drain(false);
  }

  /** Ends the stream: returns what is left as sentences. */
  flush(): string[] {
    const out = this.drain(true);
    const rest = this.buf;
    this.buf = "";
    return [...out, ...forceSplit(rest)];
  }

  /** The text received but not yet returned as a sentence. */
  pending(): string {
    return this.buf;
  }

  private drain(final: boolean): string[] {
    const out: string[] = [];
    for (;;) {
      const s = scan(this.buf, 0, final);
      if (s.kind !== "boundary") break;
      out.push(...forceSplit(this.buf.slice(0, s.end)));
      this.buf = this.buf.slice(s.next);
    }
    // A sentence that runs past the limit without a boundary is split now, so a long run-on can't stall the stream.
    this.buf = this.buf.replace(/^\s+/, "");
    while (this.buf.length > SENTENCE_MAX) {
      const cut = cutAt(this.buf);
      const part = this.buf.slice(0, cut).trim();
      if (part) out.push(part);
      this.buf = this.buf.slice(cut).replace(/^\s+/, "");
    }
    return out;
  }
}

/** Splits a whole text (push + flush). */
export function splitSentences(text: string): string[] {
  const s = new SentenceSplitter();
  return [...s.push(text), ...s.flush()];
}
