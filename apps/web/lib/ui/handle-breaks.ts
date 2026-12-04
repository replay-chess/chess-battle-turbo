// Where a username may wrap. Chess handles have no spaces ("FairChess_on_YouTube", "knightowl_88", "MagnusCarlsen"), so
// a narrow card used to break them at any letter ("FairChess_on_YouTub / e": staging m4, 2026-12-03). The natural seams
// are after an underscore, a hyphen or a dot, and between a lower-case letter or digit and the next capital. A card
// renders one `<wbr>` at each seam and keeps `overflow-wrap: anywhere` only as the last resort for a seamless handle
// longer than its line.

/** The handle cut at its seams: rejoining the parts gives the handle back unchanged. */
export function handleSegments(handle: string): string[] {
  const out: string[] = [];
  let cur = "";
  for (let i = 0; i < handle.length; i++) {
    const ch = handle[i]!;
    const next = handle[i + 1];
    cur += ch;
    const afterSeparator = ch === "_" || ch === "-" || ch === ".";
    const camel = /[a-z0-9]/.test(ch) && next !== undefined && /[A-Z]/.test(next);
    if ((afterSeparator || camel) && next !== undefined) {
      out.push(cur);
      cur = "";
    }
  }
  if (cur) out.push(cur);
  return out;
}
