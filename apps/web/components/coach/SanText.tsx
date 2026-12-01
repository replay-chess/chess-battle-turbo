// SanText (phase-07 plan §4.2.2, §4.2.8 "SAN is always in Geist Mono"): one coach sentence with its chess moves set in
// the mono face. React text nodes only: the sentence is never parsed as HTML and `dangerouslySetInnerHTML` is never
// used, so model text, a question echoed back or a stored answer cannot inject markup (§11.2). No hooks, so it renders
// in server and client components alike.
//
// What counts as a move: castling, a piece move (`Nf3`, `Rxf5`, `Nbd7`, `R1e2`), a pawn capture (`exd5`), a promotion
// (`e8=Q`), each with an optional `+`/`#`, and any of those after a move number (`19.Rxf5`, `18…Bg3`, `18...Bg3`,
// `19. Rxf5`, `17.b3`). A bare pawn move (`b3`) is indistinguishable from a square ("the bishop on f5"), so it is set in
// mono only when the caller names it in `moves` (the sentence frame's `checks[].san`, which the verifier resolved).
// Nothing is ever computed from the matched text; it is presentation only.
//
// "Checked" (FIX-3, verify-3 S2): a chip carries `data-checked` and the tooltip only when its move is one the server's
// verifier resolved in this sentence (`checks[].san`, compared without move number and +/#), worded by where the
// verifier found it (`checks[].source`). A move-looking token the verifier did not vouch for stays a plain mono span.
import type { ReactNode } from "react";
import type { CoachCheck } from "@repo/contracts/http/coach";
import { SAN_CHECKED_TITLES } from "@/lib/coach/copy";
import { cn } from "@/lib/utils";

const PIECE = "[KQRBN][a-h]?[1-8]?x?[a-h][1-8]";
const PAWN_CAPTURE = "[a-h]x[a-h][1-8](?:=[QRBN])?";
const PROMOTION = "[a-h][18]=[QRBN]";
const CASTLE = "O-O-O|O-O";
const CORE = `(?:${CASTLE}|${PIECE}|${PAWN_CAPTURE}|${PROMOTION})[+#]?`;
const NUMBERED = `\\d{1,3}(?:\\.\\.\\.|…|\\.)\\s?(?:${CASTLE}|${PIECE}|${PAWN_CAPTURE}|[a-h][1-8](?:=[QRBN])?)[+#]?`;
// Prefix group instead of a lookbehind (older Safari has none): a move starts the text or follows a non-word character.
const MOVE_RE = new RegExp(`(^|[^A-Za-z0-9])(${NUMBERED}|${CORE})(?![A-Za-z0-9])`, "g");
const BARE_PAWN = /^[a-h][1-8](?:=[QRBN])?[+#]?$/;

export type SanSegment = { text: string; san: boolean };

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The sentence cut into prose and move segments (exported for tests and for SanText's callers that need plain text). */
export function sanSegments(text: string, moves: readonly string[] = []): SanSegment[] {
  const extra = moves
    .map((m) => m.trim())
    .filter((m) => BARE_PAWN.test(m))
    .sort((a, b) => b.length - a.length)
    .map(escapeRe);
  const re = extra.length
    ? new RegExp(`(^|[^A-Za-z0-9])(${NUMBERED}|${CORE}|(?:${extra.join("|")})[+#]?)(?![A-Za-z0-9])`, "g")
    : new RegExp(MOVE_RE.source, "g");
  const out: SanSegment[] = [];
  let at = 0;
  for (const m of text.matchAll(re)) {
    const start = (m.index ?? 0) + m[1]!.length;
    const san = m[2]!;
    if (start > at) out.push({ text: text.slice(at, start), san: false });
    out.push({ text: san, san: true });
    at = start + san.length;
  }
  if (at < text.length) out.push({ text: text.slice(at), san: false });
  return out;
}

export type SanTextProps = {
  text: string;
  /** Moves to set in mono besides the ones the pattern finds (bare pawn moves are only mono when named here). */
  moves?: readonly string[];
  className?: string;
  /** The mono span's class (default `font-mono`). */
  sanClassName?: string;
  /**
   * The moves the server's verifier checked in this sentence (`sentence.checks`, or a stored answer's `c`): only these
   * chips carry `data-checked` and the "Checked: …" tooltip (plan §1.2 T2), worded by their source.
   */
  checks?: readonly CoachCheck[];
};

/** A chip's move without its move number and check/mate sign ("19…Rxf5+" → "Rxf5"), as checks[].san is compared. */
export function bareSan(token: string): string {
  return token
    .replace(/^\d{1,3}(?:\.\.\.|…|\.)\s?/, "")
    .replace(/[+#]+$/, "")
    .replace(/0-0-0/g, "O-O-O")
    .replace(/0-0/g, "O-O");
}

export function SanText({ text, moves, className, sanClassName = "font-mono", checks = [] }: SanTextProps) {
  const bySan = new Map<string, CoachCheck>();
  for (const c of checks) if (!bySan.has(bareSan(c.san))) bySan.set(bareSan(c.san), c);
  const mono = [...(moves ?? []), ...checks.map((c) => c.san)];
  const nodes: ReactNode[] = sanSegments(text, mono).map((seg, i) => {
    if (!seg.san) return seg.text;
    const check = bySan.get(bareSan(seg.text));
    return (
      <span
        key={i}
        className={sanClassName}
        translate="no"
        data-checked={check ? "" : undefined}
        data-source={check ? check.source : undefined}
        title={check ? SAN_CHECKED_TITLES[check.source] : undefined}
      >
        {seg.text}
      </span>
    );
  });
  return <span className={cn(className)}>{nodes}</span>;
}
