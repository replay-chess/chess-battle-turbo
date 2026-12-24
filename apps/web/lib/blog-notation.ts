// Chess move notation inside a blog heading (regression blog-heading-digit-one). The headings' display serif
// (Instrument Serif; the served font has only ccmp/liga/locl, no stylistic set or alternate "1") draws "1" like "l", so
// "25...Nxd1" read "25...Nxdl" and "11...Na4" read "ll...Na4". components/mdx/heading-notation.tsx draws the runs this
// finds in the body font. Plain numbers and years ("1956", "Top 10", "Moment 1") are not notation and stay serif.
// Pure; lib/blog-notation.test.ts.

export type NotationRun = { text: string; notation: boolean };

// One SAN move: castling, a piece move (optional file/rank/square disambiguation, capture), or a pawn move (optional
// capture, promotion); then check/mate and an annotation.
const SAN = String.raw`(?:O-O(?:-O)?|[KQRBN](?:[a-h][1-8]|[a-h]|[1-8])?x?[a-h][1-8]|(?:[a-h]x)?[a-h][1-8](?:=?[QRBN])?)[+#]?(?:[!?]{1,2})?`;
// An optional move number ("17.", "11...", "1…", one space allowed after it) before the move; whole words only, so
// "2Be6", "Be6x" and "B2B" are not moves.
const NOTATION = new RegExp(String.raw`(?<![A-Za-z0-9])(?:\d+(?:\.\.\.|\.|…) ?)?${SAN}(?![A-Za-z0-9-])`, "g");

/** The text split into notation and plain runs, in order; the runs join back to `text`. */
export function splitChessNotation(text: string): NotationRun[] {
  const out: NotationRun[] = [];
  let last = 0;
  for (const m of text.matchAll(NOTATION)) {
    if (m.index > last) out.push({ text: text.slice(last, m.index), notation: false });
    out.push({ text: m[0], notation: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), notation: false });
  return out;
}
