// Phase 10 persona states (phase-10 plan 6.10; testing X4; build plan WP0-SCHEMA): the exact account states P10's e2e
// specs lease from the pool (E2E_POOL_* users and S only; the shared letters A–R only ever gain data and are never
// reset; pool users 17-24 hold the staging seed and are refused by the P10 writer). Pure data: no Prisma import, so
// Playwright and the web's persona registry (apps/web/e2e/personas/p10.ts) can load it. The writer is
// ./p10-personas.ts (`writeP10Persona`), applied by apps/web/scripts/dev/personas.ts after P1's billing UPDATE, P3's
// game clear, P4's / P5's / P6's / P7's / P8's / P9's state; `clearP10State` runs on every other reset.
//
//   p10-profile       member, username p10a_<NN>, default prefs; 12 games: 7 online (real CC0 Lichess games against a
//                     synthetic opponent), 2 legend practice games (Opera, Kasparov–Topalov), 3 imported (the Chess.com
//                     fixture account through the real mapper, on a linked account); the 2 newest online games graded by
//                     the RUNNING worker; milestones FIRST_REVIEW and RATING_PEAK:blitz achieved, REVIEWS_100 at 2/100
//   p10-rival         member, username p10r_<NN>, public; 6 online games against the slot partner (the other pool slot
//                     of the same Playwright worker: the p10-profile user of profile-other.spec), 3W 1D 2L for the
//                     rival, the newest today; the 2 newest graded by the worker. Lease it after p10-profile (that
//                     reset deletes the profile user's games, these included)
//   p10-username      member, username p10u_<NN>, usernameChangedAt NULL and no history rows (no 30-day cooldown)
//   p10-export        member, no data_export_jobs rows and no EXPORT_BUILD row (the once-per-24 h limit starts at 0)
//   p10-notify        member, no push subscriptions, no notifications, default channels, timeZone Asia/Kolkata
//   p10-trial         in the free trial, 5 days left (P1 trial5)
//   p10-paid-monthly  active monthly member (P1 member)
//   p10-pastdue       renewal failed (P1 payment_banner) + lastPaymentFailedAt 2 days ago, reason "card_declined"
//   p10-paused        active member inside a pause window: pausedFrom now − 2 d, pausedUntil now + 28 d (D6)
//   p10-switching     yearly member with a scheduled switch to monthly at the period end (scheduledPlanKey 'monthly')
//   p10-training      member with P5's training-profile defaults (P5's clear removed the profile)
//   p10-delete        the deletion fixture: member with a synthetic subscription, a linked Chess.com account, one
//                     online game against the slot partner graded by the worker (so both sides have mistakes), a report
//                     the member made about the partner and an OPEN and a DISMISSED report about the member
//   p10-newcomer      member p10w_<NN> with no game and no linked account (V4Profile new_user; QA package)
//   p10-unlinked      member p10l_<NN> with the 2 legend practice games and no linked account (V4Profile not_linked)
//
// Every P10 persona is exact for every P10 table (username history, milestones, blocks, push subscriptions,
// notifications, export jobs, the member's P10 job rows, reports about the member) and for the M10 users columns.

export const P10_PERSONA_NAMES = [
  "p10-profile",
  "p10-rival",
  "p10-username",
  "p10-export",
  "p10-notify",
  "p10-trial",
  "p10-paid-monthly",
  "p10-pastdue",
  "p10-paused",
  "p10-switching",
  "p10-training",
  "p10-delete",
  "p10-newcomer",
  "p10-unlinked",
] as const;
export type P10PersonaName = (typeof P10_PERSONA_NAMES)[number];

/** P1's billing persona a P10 persona starts from (apps/web/e2e/personas/p01.ts; `switching` is member + yearly). */
export type P10Billing = "member" | "trial5" | "payment_banner" | "switching";

/** A cell of the CC0 extract (@repo/chess-fixtures/weakness/persona-games.json, read by ./p06-persona-states.ts). */
export type P10Cell = "1500:BLITZ" | "1500:RAPID" | "1200:BLITZ";
/** The persona member's result in a picked game. */
export type P10Result = "win" | "draw" | "loss";

/** Online games: `count` games of `cell` (optionally only those the member `result`s), in extract order. */
export interface P10GamePick {
  cell: P10Cell;
  count: number;
  result?: P10Result;
}

export interface P10PersonaState {
  name: P10PersonaName;
  description: string;
  /** Design states (docs/qa/design-states.json `Board.state`) the persona is the starting point for. */
  states: readonly string[];
  billing: P10Billing;
  /** P3's writer deletes every game the member played before the P10 writer runs. */
  clearGames: boolean;
  /** The username prefix: `<prefix>_<NN>` (NN = the pool number, `s` for S); null keeps the user's username. */
  usernamePrefix: string | null;
  /** Online games against the synthetic opponent (`opponent`) or the slot partner (`partner`). */
  online: { against: "opponent" | "partner"; picks: readonly P10GamePick[]; analyse: number } | null;
  /** The two legend practice games of P3's review seed (Opera draw, Kasparov–Topalov loss). */
  legendGames: boolean;
  /** Imported games of the Chess.com fixture account on a linked account (0 = no imported game). */
  importedGames: number;
  /** A linked Chess.com account (the imported games hang off it when there are any). */
  linkedAccount: boolean;
  /** No linked account at all: the member's links (and their imported games) are deleted (exact for `not_linked`). */
  noLinkedAccount: boolean;
  /** Milestone rows written as the §8.9 evaluator awards them on this persona's rows. */
  milestones: boolean;
  /** user_settings: prefs back to the defaults (the derived columns and opt-ins emptied, consent kept). */
  defaultPrefs: boolean;
  /** users."timeZone" set by the reset (null leaves it as P4/P5 wrote it). */
  timeZone: string | null;
  /** M10 billing columns the reset writes on top of the P1 billing persona. */
  pause: boolean;
  scheduledSwitch: boolean;
  /** M4's lastPaymentFailedAt / lastPaymentFailureReason (the renewal failure the banner names). */
  paymentFailed: boolean;
  /** The deletion fixture's reports (made by the member about the partner; OPEN and DISMISSED about the member). */
  reports: boolean;
}

const DAY_MS = 86_400_000;
/** The pause window of p10-paused (plan 6.10): started 2 days ago, ends in 28 days. */
export const P10_PAUSE = { fromAgoMs: 2 * DAY_MS, untilInMs: 28 * DAY_MS } as const;
/** p10-switching: the yearly period ends in 200 days; the switch to monthly takes effect then. */
export const P10_SWITCH = { periodEndInMs: 200 * DAY_MS, planKey: "monthly" } as const;
/** p10-pastdue: the failed renewal. */
export const P10_PAYMENT_FAILURE = { agoMs: 2 * DAY_MS, reason: "card_declined" } as const;
/** p10-notify's zone (plan 6.10). */
export const P10_NOTIFY_TIME_ZONE = "Asia/Kolkata";

const BASE: Omit<P10PersonaState, "name" | "description" | "states"> = {
  billing: "member",
  clearGames: false,
  usernamePrefix: null,
  online: null,
  legendGames: false,
  importedGames: 0,
  linkedAccount: false,
  noLinkedAccount: false,
  milestones: false,
  defaultPrefs: true,
  timeZone: null,
  pause: false,
  scheduledSwitch: false,
  paymentFailed: false,
  reports: false,
};

export const P10_PERSONA_STATES: Readonly<Record<P10PersonaName, P10PersonaState>> = Object.freeze({
  "p10-profile": {
    ...BASE,
    name: "p10-profile",
    description: "Member p10a_<NN>: 12 games (7 online, 2 legend, 3 imported), 2 graded by the worker, 2 milestones achieved, no blocks",
    states: ["V4Profile.default", "V4ProfileGames.default", "V4ProfileStats.default"],
    clearGames: true,
    usernamePrefix: "p10a",
    online: {
      against: "opponent",
      picks: [
        { cell: "1500:BLITZ", count: 5 },
        { cell: "1500:RAPID", count: 2 },
      ],
      analyse: 2,
    },
    legendGames: true,
    importedGames: 3,
    linkedAccount: true,
    milestones: true,
  },
  "p10-rival": {
    ...BASE,
    name: "p10-rival",
    description: "Public member p10r_<NN> with 6 games against the slot partner (3W 1D 2L, newest today), 2 graded by the worker",
    states: ["V4ProfileOther.public"],
    clearGames: true,
    usernamePrefix: "p10r",
    online: {
      against: "partner",
      picks: [
        { cell: "1500:BLITZ", count: 3, result: "win" },
        { cell: "1500:BLITZ", count: 1, result: "draw" },
        { cell: "1500:BLITZ", count: 2, result: "loss" },
      ],
      analyse: 2,
    },
  },
  "p10-username": {
    ...BASE,
    name: "p10-username",
    description: "Member p10u_<NN> who never changed the username (no cooldown, no history rows)",
    states: ["V4SettingsAccount.default"],
    usernamePrefix: "p10u",
  },
  "p10-export": {
    ...BASE,
    name: "p10-export",
    description: "Member with 2 legend practice games and no data export yet (the once-per-24 h export limit starts at 0)",
    states: ["V4SettingsAccount.default"],
    usernamePrefix: "p10e",
    // games.pgn needs games of this member: without them the archive held only what an earlier persona had left on the
    // pool user, and nothing on a fresh database (regression: p10-export-no-games).
    clearGames: true,
    legendGames: true,
  },
  "p10-notify": {
    ...BASE,
    name: "p10-notify",
    description: "Member in Asia/Kolkata with no push subscription, no notification and the default channels",
    states: ["V4SettingsNotifications.push_off", "V3NotifPrompt.ask"],
    usernamePrefix: "p10n",
    timeZone: P10_NOTIFY_TIME_ZONE,
  },
  "p10-trial": {
    ...BASE,
    name: "p10-trial",
    description: "In the free trial with 5 days left",
    states: ["V4Membership.trial"],
    billing: "trial5",
    usernamePrefix: "p10t",
  },
  "p10-paid-monthly": {
    ...BASE,
    name: "p10-paid-monthly",
    description: "Active monthly member, 30 days left in the period",
    states: ["V4Membership.active", "V4PlanSwitch.preview", "V4CancelSub.offer"],
    usernamePrefix: "p10m",
  },
  "p10-pastdue": {
    ...BASE,
    name: "p10-pastdue",
    description: "Renewal failed 2 days ago (past_due, card_declined), 4 days of paid access left",
    states: ["V4Membership.past_due"],
    billing: "payment_banner",
    usernamePrefix: "p10f",
    paymentFailed: true,
  },
  "p10-paused": {
    ...BASE,
    name: "p10-paused",
    description: "Member inside a pause window (started 2 days ago, ends in 28 days)",
    states: ["V4CancelSub.paused"],
    usernamePrefix: "p10p",
    pause: true,
  },
  "p10-switching": {
    ...BASE,
    name: "p10-switching",
    description: "Yearly member with a switch to monthly scheduled at the period end (in 200 days)",
    states: ["V4Membership.switching"],
    billing: "switching",
    usernamePrefix: "p10s",
    scheduledSwitch: true,
  },
  "p10-training": {
    ...BASE,
    name: "p10-training",
    description: "Member with P5's training-profile defaults",
    states: ["V4Settings.default"],
    usernamePrefix: "p10g",
  },
  "p10-delete": {
    ...BASE,
    name: "p10-delete",
    description: "Deletion fixture: subscription, linked Chess.com account, 1 graded game vs the slot partner, mistakes, reports",
    states: ["V4DeleteAccount.active_sub"],
    clearGames: true,
    usernamePrefix: "p10d",
    online: { against: "partner", picks: [{ cell: "1200:BLITZ", count: 1 }], analyse: 1 },
    linkedAccount: true,
    reports: true,
  },
  "p10-newcomer": {
    ...BASE,
    name: "p10-newcomer",
    description: "Member p10w_<NN> who has played nothing yet: no game, no linked account, no milestone",
    states: ["V4Profile.new_user"],
    clearGames: true,
    usernamePrefix: "p10w",
    noLinkedAccount: true,
  },
  "p10-unlinked": {
    ...BASE,
    name: "p10-unlinked",
    description: "Member p10l_<NN> with the 2 legend practice games and no linked Chess.com or Lichess account",
    states: ["V4Profile.not_linked"],
    clearGames: true,
    usernamePrefix: "p10l",
    legendGames: true,
    noLinkedAccount: true,
  },
});

export function isP10PersonaName(name: string): name is P10PersonaName {
  return (P10_PERSONA_NAMES as readonly string[]).includes(name);
}

export function getP10PersonaState(name: string): P10PersonaState {
  if (!isP10PersonaName(name)) throw new Error(`unknown P10 persona "${name}" (known: ${P10_PERSONA_NAMES.join(", ")})`);
  return P10_PERSONA_STATES[name];
}

/** The persona's username: `<prefix>_<NN>` for pool user NN, `<prefix>_s` for S (matches §8.6's regex). */
export function p10Username(prefix: string, slot: number | "S"): string {
  const tail = slot === "S" ? "s" : String(slot).padStart(2, "0");
  const name = `${prefix}_${tail}`;
  if (!/^[A-Za-z0-9][A-Za-z0-9_]{2,19}$/.test(name)) throw new Error(`persona username ${name} breaks the username rules`);
  return name;
}

/**
 * The slot partner of pool user `n`: the other slot of the same Playwright worker (lease.ts: pool = parallelIndex × 2
 * + index + 1, so slots pair as 1-2, 3-4, …). The rival and the deletion fixture play their games against it.
 */
export function p10PartnerSlot(n: number): number {
  if (!Number.isInteger(n) || n < 1) throw new Error(`pool user ${n} has no slot partner`);
  return n % 2 === 0 ? n - 1 : n + 1;
}

/** Pool users 17-24 hold the staging seed: the P10 writer never resets them or plays games against them. */
export const P10_FORBIDDEN_POOL = { from: 17, to: 24 } as const;
export function isForbiddenPoolSlot(n: number): boolean {
  return n >= P10_FORBIDDEN_POOL.from && n <= P10_FORBIDDEN_POOL.to;
}
