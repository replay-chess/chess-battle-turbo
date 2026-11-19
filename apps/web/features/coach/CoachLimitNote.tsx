// The footer note while the coach cannot take a question (phase-07 plan §4.2.3 `ratelimit` / `in_flight`, §4.2.8):
// - burst (429 `rate_limited`): "Too many questions at once. Try again in 30 s.", the seconds a `role="timer"` that is
//   not live, so the note is announced once when it appears and once more at zero (the polite row changes to
//   "You can ask again.") rather than every second;
// - fair use (429 `fair_use_limit`, or a quota already reached on load): the copy for its scope (member day, month or
//   cost; trial day or trial total) and the link "About fair use" → /help#fair-use;
// - in flight (409 `in_flight`): "Still answering your last question in another tab."
// Built from the kit Banner (`layout="note"`, `role="status"`), as the plan asks of P1's `RateLimitedInline`, which
// does not exist (interface check §1); the machine's TICK owns the clock, so P1's RetryCountdown hook is not used.
// All numbers come from the reducer's limit and COACH_LIMITS through lib/coach/copy.ts.
import Link from "next/link";
import { Clock } from "lucide-react";
import { COACH_LIMITS } from "@repo/contracts/limits";
import { Banner } from "@/components/ui/banner";
import { ABOUT_FAIR_USE, burstNote, fairUseNote, IN_FLIGHT_NOTE } from "@/lib/coach/copy";
import type { limitView } from "./coachMachine";

export type CoachLimitView = NonNullable<ReturnType<typeof limitView>>;

export const LIMIT_OVER_NOTE = "You can ask again.";

export function CoachLimitNote({
  view,
  period,
  timeZone,
}: {
  view: CoachLimitView;
  period: "month" | "trial";
  timeZone: string | null;
}) {
  if (view.kind === "in_flight") {
    return (
      <Banner tone="warn" layout="note" icon={<Clock />} data-testid="coach-limit-note" className="co-fade">
        <span data-kind="in_flight">{IN_FLIGHT_NOTE}</span>
      </Banner>
    );
  }
  if (view.kind === "burst") {
    const over = view.seconds <= 0;
    const text = burstNote(Math.max(1, view.seconds));
    const [before, after] = text.split(/\d+ s\./);
    return (
      <Banner tone="warn" layout="note" icon={<Clock />} data-testid="coach-limit-note">
        <span data-kind="burst">
          {over ? (
            LIMIT_OVER_NOTE
          ) : (
            <>
              {before}
              <span role="timer" aria-live="off" data-testid="coach-countdown">
                <span className="co-mono">{view.seconds}</span> s
              </span>
              .{after}
            </>
          )}
        </span>
      </Banner>
    );
  }
  return (
    <Banner tone="warn" layout="note" icon={<Clock />} data-testid="coach-limit-note">
      <span data-kind="fair_use" data-scope={view.scope} className="flex flex-col gap-1">
        <span>{fairUseNote({ scope: view.scope, period, resetsAt: view.resetsAt, timeZone, limits: COACH_LIMITS })}</span>
        <Link href={ABOUT_FAIR_USE.href} className="inline-flex min-h-6 items-center self-start text-ui underline underline-offset-3 pointer-coarse:min-h-11" data-testid="coach-fair-use-link">
          {ABOUT_FAIR_USE.label}
        </Link>
      </span>
    </Banner>
  );
}
