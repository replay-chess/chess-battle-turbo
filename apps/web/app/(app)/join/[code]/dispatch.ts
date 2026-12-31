// What `/join/<segment>` is (phase-09 plan §7.6, interface-check §0.3): one dynamic segment serves both formats.
//   an 8-character challenge code (after normalising: hyphens, spaces, O→0, I/L→1, upper case) → the v3 accept page,
//     for everyone (codes exist only when a flagged member created one; signed-out guests have no flag);
//   a legacy game cuid (`c` + 20–31 lower-case letters/digits) → today's friend-invite flow;
//   anything else → 404.
// Pure: the layout and the page both call it.
import { normaliseCode } from "@repo/game-core/codes/normalise";

export const LEGACY_REF = /^c[a-z0-9]{20,31}$/;

export type JoinTarget = { kind: "challenge"; code: string; canonical: boolean } | { kind: "legacy"; ref: string } | { kind: "none" };

export function joinTargetOf(segment: string): JoinTarget {
  let raw = segment;
  try {
    raw = decodeURIComponent(segment);
  } catch {
    return { kind: "none" };
  }
  if (LEGACY_REF.test(raw)) return { kind: "legacy", ref: raw };
  const code = normaliseCode("challenge", raw);
  if (code) return { kind: "challenge", code, canonical: code === raw };
  return { kind: "none" };
}
