// Board-state fixtures for the /dev/ui/p11/{sign-in,sign-up,verify,reset} galleries (phase-11 plan §12.3
// p11-states). Design states only: every state is also reachable on the real pages (Clerk dev instance, FAPI
// intercepts in e2e/specs/auth/*).
import type { ReturnTarget } from "@repo/contracts/http/return-target";
import { DEFAULT_RETURN_BOARD } from "@/lib/navigation/return-to";

/** /play/legend/kasparov-topalov-1999 as the resolver answers it for the seeded legend position. */
export const DEMO_TARGET: ReturnTarget = {
  kind: "legend_position",
  verb: "play",
  label: DEFAULT_RETURN_BOARD.label,
  detail: DEFAULT_RETURN_BOARD.detail,
  fen: DEFAULT_RETURN_BOARD.fen,
  orientation: "white",
};

export const DEMO_RETURN_PATH = "/play/legend/garry-kasparov-veselin-topalov-1999";

type SearchParams = Record<string, string | string[] | undefined>;

/** `?state=` when it is one of `states`, else the first (default). */
export function pickDemoState<T extends string>(states: readonly T[], sp: SearchParams): T {
  const raw = Array.isArray(sp.state) ? sp.state[0] : sp.state;
  return (states as readonly string[]).includes(raw ?? "") ? (raw as T) : states[0]!;
}
