// Where a username may wrap. Chess handles have no spaces ("FairChess_on_YouTube", "knightowl_88", "MagnusCarlsen"), so
// a narrow card used to break them at any letter ("FairChess_on_YouTub / e": staging m4, 2026-12-03). The natural seams
// are after an underscore, a hyphen or a dot; only a handle with none of them may also break between a lower-case
// letter or digit and the next capital ("Magnus / Carlsen"). A capital inside a word is not a seam when the handle has
// separators: "FairChess_on_You / Tube" broke inside "YouTube" (staging 2026-12-04). A card renders one `<wbr>` at each
// seam and keeps `overflow-wrap: anywhere` only as the last resort for a seamless part longer than its line.

const SEPARATOR = /[_.-]/;

/** The handle cut at its seams: rejoining the parts gives the handle back unchanged. */
export function handleSegments(handle: string): string[] {
  const out: string[] = [];
  const camelSeams = !SEPARATOR.test(handle.slice(0, -1));
  let cur = "";
  for (let i = 0; i < handle.length; i++) {
    const ch = handle[i]!;
    const next = handle[i + 1];
    cur += ch;
    const afterSeparator = SEPARATOR.test(ch);
    const camel = camelSeams && /[a-z0-9]/.test(ch) && next !== undefined && /[A-Z]/.test(next);
    if ((afterSeparator || camel) && next !== undefined) {
      out.push(cur);
      cur = "";
    }
  }
  if (cur) out.push(cur);
  return out;
}
