// What the tournament screens know about the viewer (from the page's `getViewer()` and `qk.me()`; phase-12 plan §5.2
// step 1, §5.3 step 1). `kind` decides the gated CTAs (D12-9: reading is open, joining needs membership).
import type { ViewerKind } from "../derive";

export type TournamentViewer = {
  kind: ViewerKind;
  /** The viewer's user ref (null signed out). */
  ref: string | null;
  /** The IANA zone for time labels (`User.timeZone`); null → the browser's. */
  timeZone?: string | null;
};
