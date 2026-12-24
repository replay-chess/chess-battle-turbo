// The activating pages' client state machine (phase-04 plan 8.5.3; 5.7). A pure reducer: no timers, no I/O. The hook
// (useActivation.ts) feeds it server answers, socket events and clock ticks, and acts on the phase it lands in.
//
//   polling ──SERVER active / SOCKET_ENTITLED──▶ success      (session reload, socket token refresh, analytics `via`)
//   polling ──SERVER failed──▶ failed                         (onboarding: replace to plan with ?status=failed)
//   polling ──TICK at STALLED_AFTER_MS (12 s)──▶ stalled      (polling continues)
//   stalled ──SERVER active / SOCKET_ENTITLED──▶ success
//   stalled ──CHECK_AGAIN──▶ polling                          (refetch with force=1; the stalled timer restarts)
//   failed  ──SERVER active within FAILED_GRACE_MS (30 s)──▶ success   (3-D Secure can succeed after a failed redirect)
//   polling / stalled ──SERVER not_found──▶ not_found         (tester F2: the URL's checkout is not the viewer's own)
//   polling / stalled ──SERVER pending {unpaid}──▶ unpaid      (tester F3, 6c9fb11e: the provider says the checkout is
//                                                              still open: "Checkout wasn't finished", nothing charged)
//   unpaid  ──SERVER active / SOCKET_ENTITLED──▶ success; ──SERVER pending {processing}──▶ polling; ──SERVER failed──▶
//           failed; no stall, no Check Again, polled quietly (finished in another tab)
//   SERVER pending {processing} sets `confirming` (sticky): the only state whose copy names a card or a payment
//   not_found ──SERVER active / SOCKET_ENTITLED──▶ success     (a second tab's genuine checkout landed); nothing else
//                                                              moves it (no stall, no Check Again, polled quietly)
//   any     ──POLL_STOPPED (180 s)──▶ unchanged phase          (the UI keeps `stalled`; Check Again restarts the poller)
//
// Checkout only: `success` starts COUNTDOWN_MS (3 s) to the destination, paused while the card has focus or hover.
// Times are epoch ms supplied by the caller. Failure comes only from the server (a recorded decline, or the provider's
// own checkout read): the return URL carries no status hint (a declined card stays on the provider's page).

export const STALLED_AFTER_MS = 12_000;
export const FAILED_GRACE_MS = 30_000;
export const POLL_STOP_MS = 180_000;
export const COUNTDOWN_MS = 3_000;

export type ActivationKind = "checkout" | "onboarding";
export type ActivationPhase = "polling" | "stalled" | "success" | "failed" | "not_found" | "unpaid";
/** How success was learned (analytics `checkout_activation_succeeded.via`). */
export type SuccessVia = "socket" | "poll" | "self_heal" | "already";

export type MachineState = {
  kind: ActivationKind;
  phase: ActivationPhase;
  /** When the page started waiting (mount); `waited_ms` is measured from here. */
  startedAt: number;
  /** When the stalled timer started (mount, or the last Check Again). */
  stalledFrom: number;
  /** When `failed` was entered (the 30 s grace window). */
  failedAt: number | null;
  failReason: "declined" | "cancelled" | null;
  /**
   * The provider said the checkout was submitted, or paid and not yet applied (pending {processing}). False on the
   * first paint and while the provider has not been asked: the copy then claims no card (tester F3, 6c9fb11e).
   */
  confirming: boolean;
  via: SuccessVia | null;
  /** True once the 180 s poller gave up (Check Again restarts it). */
  pollStopped: boolean;
  /** Active on the entitled-at-arrival page (no checkout return in the URL): "You're already a member". */
  alreadyMember: boolean;
  /** Checkout success only. null: no countdown (onboarding, or already a member). */
  countdown: { remainingMs: number; paused: boolean; lastTickAt: number } | null;
  /** The countdown reached 0: navigate to the destination (once). */
  navigate: boolean;
};

export type MachineEvent =
  | {
      type: "SERVER";
      state: "pending" | "active" | "failed" | "not_found";
      reason?: "declined" | "cancelled" | "unpaid" | "processing" | null;
      selfHeal?: boolean;
      at: number;
    }
  | { type: "SOCKET_ENTITLED"; at: number }
  | { type: "SOCKET_PAYMENT_FAILED"; at: number }
  | { type: "TICK"; at: number }
  | { type: "CHECK_AGAIN"; at: number }
  | { type: "POLL_STOPPED"; at: number }
  | { type: "COUNTDOWN_PAUSE"; at: number }
  | { type: "COUNTDOWN_RESUME"; at: number };

export type MachineInit = {
  kind: ActivationKind;
  now: number;
  /** The RSC first paint's answer (`getActivation(..., {provider: false})`). */
  initial: "pending" | "active" | "failed" | "not_found";
  initialReason?: "declined" | "cancelled" | "already_member" | "unpaid" | "processing" | null;
  /** The URL is a checkout return (`checkout=success`, or the provider's `checkout_id`). */
  isReturn: boolean;
};

function succeed(s: MachineState, via: SuccessVia, at: number): MachineState {
  const countdown = s.kind === "checkout" && !s.alreadyMember ? { remainingMs: COUNTDOWN_MS, paused: false, lastTickAt: at } : null;
  return { ...s, phase: "success", via, failedAt: null, failReason: null, countdown, navigate: false };
}

function fail(s: MachineState, reason: MachineState["failReason"], at: number): MachineState {
  return { ...s, phase: "failed", failedAt: at, failReason: reason, via: null, countdown: null };
}

export function initMachine(init: MachineInit): MachineState {
  const base: MachineState = {
    kind: init.kind,
    phase: "polling",
    startedAt: init.now,
    stalledFrom: init.now,
    failedAt: null,
    failReason: null,
    confirming: false,
    via: null,
    pollStopped: false,
    alreadyMember: false,
    countdown: null,
    navigate: false,
  };
  // A checkout_id that is not the member's own checkout (reason already_member, tester 293eb2ee) is no return either.
  if (init.initial === "active") return succeed({ ...base, alreadyMember: !init.isReturn || init.initialReason === "already_member" }, "already", init.now);
  if (init.initial === "failed") return fail(base, init.initialReason === "cancelled" ? "cancelled" : "declined", init.now);
  if (init.initial === "not_found") return { ...base, phase: "not_found" };
  return base;
}

function tickCountdown(s: MachineState, at: number): MachineState {
  const c = s.countdown;
  if (!c || s.navigate) return s;
  if (c.paused) return { ...s, countdown: { ...c, lastTickAt: at } };
  const remainingMs = Math.max(0, c.remainingMs - Math.max(0, at - c.lastTickAt));
  return { ...s, countdown: { ...c, remainingMs, lastTickAt: at }, navigate: remainingMs === 0 };
}

export function activationReducer(s: MachineState, e: MachineEvent): MachineState {
  switch (e.type) {
    case "SERVER": {
      if (e.state === "active") {
        if (s.phase === "polling" || s.phase === "stalled" || s.phase === "not_found" || s.phase === "unpaid") return succeed(s, e.selfHeal ? "self_heal" : "poll", e.at);
        if (s.phase === "failed" && s.failedAt !== null && e.at - s.failedAt <= FAILED_GRACE_MS) return succeed(s, e.selfHeal ? "self_heal" : "poll", e.at);
        return s;
      }
      const waiting = s.phase === "polling" || s.phase === "stalled" || s.phase === "unpaid";
      if (e.state === "failed" && waiting) return fail(s, e.reason === "cancelled" ? "cancelled" : "declined", e.at);
      if (e.state === "not_found" && waiting) return { ...s, phase: "not_found" };
      if (e.state === "pending" && waiting) {
        if (e.reason === "unpaid") return s.phase === "unpaid" ? s : { ...s, phase: "unpaid", confirming: false };
        if (e.reason === "processing") {
          // Back from unpaid (paid in another tab): wait again, with a fresh stall timer.
          if (s.phase === "unpaid") return { ...s, phase: "polling", confirming: true, stalledFrom: e.at };
          return s.confirming ? s : { ...s, confirming: true };
        }
      }
      return s;
    }
    case "SOCKET_ENTITLED": {
      if (s.phase === "polling" || s.phase === "stalled" || s.phase === "not_found" || s.phase === "unpaid") return succeed(s, "socket", e.at);
      if (s.phase === "failed" && s.failedAt !== null && e.at - s.failedAt <= FAILED_GRACE_MS) return succeed(s, "socket", e.at);
      return s;
    }
    case "SOCKET_PAYMENT_FAILED":
      // The socket only says "refetch": the server decides (a failure older than this checkout is not this checkout's).
      return s;
    case "TICK": {
      if (s.phase === "polling" && e.at - s.stalledFrom >= STALLED_AFTER_MS) return { ...s, phase: "stalled" };
      if (s.phase === "success") return tickCountdown(s, e.at);
      return s;
    }
    case "CHECK_AGAIN":
      return s.phase === "stalled" || (s.phase === "polling" && s.pollStopped)
        ? { ...s, phase: "polling", stalledFrom: e.at, pollStopped: false }
        : s;
    case "POLL_STOPPED":
      // The UI keeps showing what it shows; a poller that gave up while still polling shows `stalled`.
      return { ...s, pollStopped: true, phase: s.phase === "polling" ? "stalled" : s.phase };
    case "COUNTDOWN_PAUSE": {
      if (!s.countdown || s.countdown.paused) return s;
      const t = tickCountdown(s, e.at);
      return t.navigate || !t.countdown ? t : { ...t, countdown: { ...t.countdown, paused: true } };
    }
    case "COUNTDOWN_RESUME":
      return s.countdown && s.countdown.paused ? { ...s, countdown: { ...s.countdown, paused: false, lastTickAt: e.at } } : s;
  }
}

/**
 * The activation poll schedule (plan 5.7): 2 s × 6, then 5 s × 12, then 15 s, stopping at 180 s (false). `passive`
 * (Done before the trial is confirmed, Plan after a failed return): 5 s × 6, then 15 s, also stopping at 180 s.
 * `elapsedMs` = time since the poller (re)started; the n-th delay depends only on how many polls already ran.
 */
export function activationPollDelay(pollsDone: number, elapsedMs: number, passive = false): number | false {
  if (elapsedMs >= POLL_STOP_MS) return false;
  if (passive) return pollsDone < 6 ? 5_000 : 15_000;
  if (pollsDone < 6) return 2_000;
  if (pollsDone < 18) return 5_000;
  return 15_000;
}

/**
 * Whether a phase polls, and how: `active` (the 5.7 schedule) while waiting, `passive` for the gentle schedule (Done /
 * Plan, `not_found`, which only listens for a second tab's checkout landing, tester F2, and `unpaid`, an open checkout
 * that may still be finished in another tab, tester F3), false once settled.
 */
export function activationPollMode(phase: ActivationPhase, passive: boolean): "active" | "passive" | false {
  if (phase === "not_found" || phase === "unpaid") return "passive";
  if (phase !== "polling" && phase !== "stalled") return false;
  return passive ? "passive" : "active";
}

/** Whole seconds left on the countdown, for the copy ("in 3 seconds"). */
export function countdownSeconds(s: MachineState): number | null {
  return s.countdown ? Math.ceil(s.countdown.remainingMs / 1000) : null;
}
