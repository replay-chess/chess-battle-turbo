// The coach's member-facing copy (phase-07 plan §4.2.7, §4.2.8, §4.8, D25 f). Every fair-use number in it comes from
// the effective limits the caller passes (`effectiveLimits()` on the server, `COACH_LIMITS` on a static page), never
// from a literal, so `/help#fair-use`, the footer and the limit notes can never disagree with what the server enforces.
//
// Pure and dependency-free apart from the limits' type: client components (CoachLimitNote, the footer, the help page)
// import it as well as the server (the quota label, the fallback text stored with an answer). No emoji (P1 §3.11).
import type { CoachLimits } from "@repo/contracts/limits";

export type FairUseScope = "day" | "month" | "trial" | "cost";
export type QuotaPeriod = "month" | "trial";
export type QuotaState = "ok" | "low" | "reached" | "ended";
/** The scope a remaining count is bound by (the footer's "{n} LEFT …"). */
export type BindingScope = "day" | "month" | "trial";

// ── Footer labels (§4.2.8 `leftLbl`; the board's "Unlimited questions" is replaced, OQ1) ─────────────────────────
export const ENGINE_CHECKED_LABEL = "ENGINE-CHECKED ANSWERS";
export const FAIR_USE_PAUSE_LABEL = "FAIR-USE PAUSE";
export const MEMBERSHIP_ENDED_LABEL = "MEMBERSHIP ENDED";
/** The footer's right label (hidden at ≤ 620 px tall). */
/** The tooltip of a move chip the verifier checked against the engine's line (plan §1.2 T2). */
export const SAN_CHECKED_TITLE = "Checked: legal here, from the engine’s line";
/**
 * FIX-3 (verify-3 S2): the tooltip says where the server's verifier found the move (`checks[].source`): a move of the
 * game itself is neither "legal here" nor "from the engine".
 */
export const SAN_CHECKED_TITLES = {
  engine: SAN_CHECKED_TITLE,
  game: "Checked: the move played in this game",
  tool: "Checked: legal here, confirmed by the engine",
  whatif: "Checked: legal in this what-if line",
} as const satisfies Record<"engine" | "game" | "tool" | "whatif", string>;
export const FOOTER_RIGHT_LABEL = "Included in your membership";
/** The same label for a trialist (their questions come with the trial, not a membership). */
export const FOOTER_RIGHT_LABEL_TRIAL = "Included in your trial";

/**
 * The footer's right label (§4.2.8), or null when it would contradict or crowd the left one: in the paywall
 * ("MEMBERSHIP ENDED") and during a fair-use pause (the reset time needs the room on a phone).
 */
export function footerRightLabel(input: { paywall: boolean; paused: boolean; trial: boolean }): string | null {
  if (input.paywall || input.paused) return null;
  return input.trial ? FOOTER_RIGHT_LABEL_TRIAL : FOOTER_RIGHT_LABEL;
}

const LEFT_SUFFIX: Readonly<Record<BindingScope, string>> = {
  day: "LEFT TODAY",
  month: "LEFT THIS MONTH",
  trial: "LEFT IN TRIAL",
};

/** "{n} LEFT TODAY" | "{n} LEFT THIS MONTH" | "{n} LEFT IN TRIAL". */
export function leftLabel(n: number, scope: BindingScope): string {
  return `${Math.max(0, Math.trunc(n))} ${LEFT_SUFFIX[scope]}`;
}

/**
 * The footer's left label: membership ended → MEMBERSHIP ENDED; a cap reached → FAIR-USE PAUSE; at or below
 * `lowAt` questions left → "{n} LEFT …" of the binding scope; otherwise ENGINE-CHECKED ANSWERS.
 */
export function footerLabel(input: { state: QuotaState; remaining: number; binding: BindingScope; lowAt: number }): string {
  if (input.state === "ended") return MEMBERSHIP_ENDED_LABEL;
  if (input.state === "reached") return FAIR_USE_PAUSE_LABEL;
  if (input.remaining <= input.lowAt) return leftLabel(input.remaining, input.binding);
  return ENGINE_CHECKED_LABEL;
}

// ── Dates in the viewer's zone ─────────────────────────────────────────────────────────────────────────────────
function safeZone(timeZone: string | null | undefined): string {
  if (!timeZone) return "UTC";
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone });
    return timeZone;
  } catch {
    return "UTC";
  }
}

/** "1 Dec" in the viewer's zone. */
export function shortDate(instant: Date | string, timeZone: string | null | undefined): string {
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: safeZone(timeZone) }).format(new Date(instant));
}

/** "00:00" in the viewer's zone. */
export function clockTime(instant: Date | string, timeZone: string | null | undefined): string {
  return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: safeZone(timeZone) }).format(
    new Date(instant),
  );
}

/** "5H 12M" (whole minutes, rounded up; "0M" once due). */
export function untilLabel(resetsAt: Date | string, now: Date): string {
  const minutes = Math.max(0, Math.ceil((new Date(resetsAt).getTime() - now.getTime()) / 60_000));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h}H ${m}M` : `${m}M`;
}

/** The paused footer: "FAIR-USE PAUSE · RESETS 00:00 · IN 5H 12M". */
export function pauseFooter(input: {
  resetsAt: Date | string;
  now: Date;
  timeZone: string | null | undefined;
  scope?: FairUseScope;
  period?: QuotaPeriod;
}): string {
  // The trial's total (or cost) never resets: full fair use starts with the membership on `trialEndsAt`, as the note
  // says. Never "RESETS 21:26", a bare clock time a day away (verify-2 UI-9).
  if (input.period === "trial" && input.scope !== undefined && input.scope !== "day") {
    return `${FAIR_USE_PAUSE_LABEL} · MEMBERSHIP STARTS ${shortDate(input.resetsAt, input.timeZone).toUpperCase()}`;
  }
  // A reset a day or more away (the month, the cost cap) is a date, as the note says ("1 Dec").
  if (new Date(input.resetsAt).getTime() - input.now.getTime() >= 24 * 3_600_000) {
    return `${FAIR_USE_PAUSE_LABEL} · RESETS ${shortDate(input.resetsAt, input.timeZone).toUpperCase()}`;
  }
  return `${FAIR_USE_PAUSE_LABEL} · RESETS ${clockTime(input.resetsAt, input.timeZone)} · IN ${untilLabel(input.resetsAt, input.now)}`;
}

// ── Limit notes (§4.2.8) ───────────────────────────────────────────────────────────────────────────────────────
/** The link under every fair-use note. */
export const ABOUT_FAIR_USE = { label: "About fair use", href: "/help#fair-use" } as const;

/** The 429 `rate_limited` note (burst). */
export function burstNote(retryAfterSec: number): string {
  return `Too many questions at once. Try again in ${Math.max(1, Math.ceil(retryAfterSec))} s.`;
}

/**
 * The 429 `fair_use_limit` note for the scope that was reached: member day, member month or cost, trial day, trial
 * total or trial cost. `resetsAt` is the quota's (the 1st of next month, or `trialEndsAt` for a trial scope).
 */
export function fairUseNote(input: {
  scope: FairUseScope;
  period: QuotaPeriod;
  resetsAt: Date | string;
  timeZone: string | null | undefined;
  limits: CoachLimits;
}): string {
  if (input.period === "trial") {
    if (input.scope === "day") {
      return `You’ve used today’s ${input.limits.trial.perDay} trial questions. They reset at midnight in your time zone.`;
    }
    return `You’ve used the coach questions included in your trial. Full fair use starts with your membership on ${shortDate(input.resetsAt, input.timeZone)}.`;
  }
  if (input.scope === "day") {
    return "You’ve reached today’s fair-use limit for coach questions. It resets at midnight in your time zone.";
  }
  return `You’ve reached this month’s fair-use limit for coach questions. It resets on ${shortDate(input.resetsAt, input.timeZone)}.`;
}

export const IN_FLIGHT_NOTE = "Still answering your last question in another tab.";
export const STOPPED_CAPTION = "Stopped";
export const CONNECTION_LOST_NOTE = "Connection lost. The part above was checked.";
export const OFFLINE_PLACEHOLDER = "Needs a connection";
export const MAINTENANCE_NOTE = "The coach is paused for maintenance.";
export const COACH_AND_ENGINE_OFFLINE = "The coach and the engine are offline. Try again in a minute.";
export const ANALYSIS_FAILED_NOTE = "The review couldn't finish, so the coach has nothing to check against yet.";

// ── Fallback answers (§4.2.8 "Fallback"; stored as FallbackV1.text ≤ 300) ──────────────────────────────────────
export type FallbackReasonName = "unverified" | "timeout" | "upstream" | "refusal" | "engine_unavailable" | "paused";

export const FALLBACK_TEXT_MAX = 300;

/** The second line of a fallback, one per reason. `san` names the what-if move for `engine_unavailable`. */
export function fallbackReasonLine(reason: FallbackReasonName, san?: string | null): string {
  switch (reason) {
    case "upstream":
      return "The coach is offline right now, so this answer isn’t verified.";
    case "timeout":
      // FIX-C (run 1 Q4): a slow answer is not an offline coach.
      return "The coach took too long to answer, so this answer isn’t verified.";
    case "unverified":
      return "Its explanation didn’t pass our checks, so we’re showing the engine instead.";
    case "engine_unavailable":
      // Round 7 E: the worker can be reachable and still fail (a refused signature, a busy queue, a slow search), so
      // never "offline": what failed, and that a retry may work.
      return `The engine couldn’t check ${san ? san : "that move"} just now. Try again in a minute.`;
    case "refusal":
      return "I can’t help with that one. Here is the engine’s line for this position.";
    case "paused":
      return "The coach is taking a short break.";
  }
}

/**
 * The whole fallback text: "I’m not certain about this one. Here is the engine’s best line instead: 19.Rxf5 Bh2+
 * 20.Kh1 (+2.7)." plus the reason line. Without an engine line (no stored line and no engine), the coach-and-engine
 * offline sentence.
 */
export function fallbackText(
  reason: FallbackReasonName,
  line: { moves: string; evalText: string } | null,
  san?: string | null,
  /** FIX-C (run 1 Q4, Q9): the engine line does not answer the question asked (another move, the opening …). */
  unrelated = false,
): string {
  if (!line) {
    const text = reason === "refusal" || reason === "unverified" || reason === "paused"
      ? `I’m not certain about this one. ${fallbackReasonLine(reason, san)}`
      : reason === "engine_unavailable"
        ? fallbackReasonLine(reason, san)
        : COACH_AND_ENGINE_OFFLINE;
    return text.slice(0, FALLBACK_TEXT_MAX);
  }
  const first = unrelated
    ? `I’m not certain about this one. I couldn’t answer that question, so here is the engine’s best line in this position: ${line.moves} (${line.evalText}).`
    : `I’m not certain about this one. Here is the engine’s best line instead: ${line.moves} (${line.evalText}).`;
  return `${first} ${fallbackReasonLine(reason, san)}`.slice(0, FALLBACK_TEXT_MAX);
}

// ── /help#fair-use (§4.8, D25 f; P11's content/help.ts carries the same Q&A) ───────────────────────────────────
export type FairUseHelp = { id: "fair-use"; topic: string; q: string; a: string };

/** The help page's fair-use Q&A, from the effective limits. */
export function fairUseHelp(limits: CoachLimits): FairUseHelp {
  return {
    id: "fair-use",
    topic: "Coach & review",
    q: "Is there a limit on coach questions?",
    a:
      "Fair use for the coach. Your membership includes the coach. To keep it fast and affordable for everyone, each " +
      `member can ask up to ${limits.member.perDay} questions a day and ${limits.member.perMonth} a month. During the ` +
      `free trial the limits are ${limits.trial.perDay} a day and ${limits.trial.perTrial} in total. Answers to suggested ` +
      "questions you already asked, and explanations of your key moments, don't count. Limits reset at midnight in your " +
      "time zone, and on the 1st of each month.",
  };
}
