// The review → drill funnel's click event (phase-05 plan §10.1: `drill_from_review_clicked`, then
// `train_session_started{source: review_complete}`). fix-r8 (reg-5920 review-to-bank.spec:74, "drill_from_review_clicked
// count 0" now and then): Drill These {n} Mistakes is a client island in a server-rendered page, so a click before
// the page hydrated follows the plain link and its onClick never runs: the funnel lost that member's step. The click
// (or Enter) marks the tab; the runner a review_complete session opens in reports the step itself when no mark is
// there, so every click is counted once, hydrated or not.
import { trackReview } from "../telemetry";

export const CLICKED_KEY = "rc.drillFromReviewClicked";
const clamp = (n: number) => Math.min(10, Math.max(1, Math.round(n) || 1));

type Deps = {
  track?: (mistakes: number) => void;
  storage?: () => Pick<Storage, "getItem" | "setItem" | "removeItem">;
};
const sendEvent = (mistakes: number) => trackReview("drill_from_review_clicked", { mistakes: clamp(mistakes) });
const session = () => sessionStorage;

/** The funnel event, from the click and from CompleteKeys' Enter (FIX-2: the keyboard path counts too). */
export function trackDrillClicked(mistakes: number, { track = sendEvent, storage = session }: Deps = {}): void {
  track(mistakes);
  try {
    storage().setItem(CLICKED_KEY, "1");
  } catch {
    // No storage: the runner cannot tell, and it never reports the step itself (no double count).
  }
}

/**
 * On the runner, when a NEW review_complete session starts: the click's event if the click itself could not send it
 * (before hydration). A tab without storage reports nothing here (the click may have sent it).
 */
export function reportUnhydratedDrillClick(mistakes: number, { track = sendEvent, storage = session }: Deps = {}): void {
  let clicked: boolean;
  try {
    clicked = storage().getItem(CLICKED_KEY) === "1";
    storage().removeItem(CLICKED_KEY);
  } catch {
    return;
  }
  if (!clicked) track(mistakes);
}
