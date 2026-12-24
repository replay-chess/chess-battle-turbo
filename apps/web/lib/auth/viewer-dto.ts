// DTO builders for the viewer (plan §7.3). Pure: no database, Clerk, env or clock access.
//
//   toMeUser(record)                      → MeData.user
//   meDataOf(viewer, flags, buildId)      → MeData (GET /api/me, the (app) layout's qk.me() seed after 1B·J)
//   toLegacySubscription(...)             → the Phase 0 SubscriptionResponse (GET /api/subscription, and
//                                           BillingRefreshData.legacy for useUserStore until P10)
//   viewerRatingsOf(record)               → P9: the effective game rating per pool (row, seed rule, defaults)
//   ratingHeadline(ratings)               → P9: "Blitz 1184" / "Blitz 1102?" / null (the headline pool, plan 8.8)
//
// Fixed key order everywhere: the private-etag tier hashes the serialised body (lib/api/etag.ts).
import type { MeAccount, MeData, MeImport, MeUser } from "@repo/contracts/http/me";
import type { Badges } from "@repo/contracts/http/train";
import type { OnboardingView } from "@repo/contracts/http/onboarding";
import type { OnboardingGoalDb, OnboardingStepDb, RatingBandDb } from "@repo/contracts/http/p04-plain";
import { parseRatings } from "@repo/db/json";
import { headlineLabel } from "@repo/game-core/rating/display";
import {
  RATING_BAND_MIDPOINTS,
  SEED_POOLS,
  effectiveRating,
  type EffectiveRating,
  type ProviderRatings,
  type RatingBandKey,
  type SeedInputs,
  type SeedPool,
  type StoredPoolRating,
} from "@repo/game-core/rating/seed";
import type { EntitlementSummary } from "../billing/entitlement-rules";

/** The onboarding fields MeData.onboarding reads (lib/auth/viewer.ts's ViewerOnboarding satisfies it). */
export type MeOnboardingSource = {
  step: OnboardingStepDb;
  onboarded: boolean;
  onboardedAt: Date | null;
  ratingBand: RatingBandDb | null;
  ratingBandSource: string | null;
  initialRating: number | null;
  goals: readonly OnboardingGoalDb[];
  dailyMinutes: number | null;
};

/**
 * The viewer fields MeData reads (lib/auth/viewer.ts's Viewer satisfies it). The P4 fields are optional: a viewer
 * without them (a P1 shell record, a test fixture) serialises the P1 MeData unchanged.
 */
export type MeSource = {
  user: MeUser;
  entitlement: MeData["entitlement"];
  onboarding?: MeOnboardingSource;
  accounts?: readonly MeAccount[];
  importRun?: MeImport | null;
  /** P5: the nav badges from the viewer statement (absent on records without the badge facts). */
  badges?: Badges;
  /** P9: the effective game ratings (absent on records without the ratings LATERAL). */
  ratings?: ViewerRatings;
};

/** The record columns MeData.user reads. */
export type MeUserRecord = {
  referenceId: string;
  code: string;
  name: string;
  email: string;
  profilePictureUrl: string | null;
  /** Prisma `Role` ("USER" | "ADMIN"). */
  role: string;
  onboarded: boolean;
  blitzRating?: number | null;
  rapidRating?: number | null;
  /** P4 (R-03): IANA zone; absent on P1 shell records. */
  timeZone?: string;
};

const NAME_MAX = 120;

/** "Blitz 1184" | "Rapid 1320" | null (plan §8.2). */
export function ratingLabelOf(record: Pick<MeUserRecord, "blitzRating" | "rapidRating">): string | null {
  if (record.blitzRating) return `Blitz ${record.blitzRating}`;
  if (record.rapidRating) return `Rapid ${record.rapidRating}`;
  return null;
}

export function toMeUser(record: MeUserRecord): MeUser {
  const name = (record.name ?? "").trim();
  return {
    ref: record.referenceId,
    code: record.code,
    name: name.length > NAME_MAX ? name.slice(0, NAME_MAX) : name,
    email: record.email,
    avatarUrl: record.profilePictureUrl ?? null,
    role: record.role === "ADMIN" ? "admin" : "user",
    onboarded: Boolean(record.onboarded),
    ratingLabel: ratingLabelOf(record),
    ...(record.timeZone ? { timeZone: record.timeZone } : {}),
  };
}

// ── P9 game ratings (phase-09 plan 7.7, 8.7, 8.8) ───────────────────────────────────────────────────────────────

/** The effective rating of each rated pool, in SEED_POOLS order (BULLET, BLITZ, RAPID). */
export type ViewerRatings = readonly EffectiveRating[];

/** The record fields the ratings read: the player_ratings json, the linked accounts' RatingsV1 and the onboarding level. */
export type ViewerRatingsSource = {
  gameRatings?: unknown;
  linkedAccounts?: readonly { provider: string; ratings?: unknown }[];
  initialRating?: number | null;
  ratingBand?: string | null;
};

const finite = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** The statement's ISO strings (isoJson: UTC with "Z"); anything else reads as unknown. */
const isoDate = (v: unknown): Date | null => {
  if (typeof v !== "string" || v === "") return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** The stored player_ratings rows by pool (malformed or unknown-pool entries are skipped). */
export function storedRatingsOf(rows: unknown): Partial<Record<SeedPool, StoredPoolRating>> {
  const out: Partial<Record<SeedPool, StoredPoolRating>> = {};
  if (!Array.isArray(rows)) return out;
  for (const raw of rows as Record<string, unknown>[]) {
    const pool = raw?.pool;
    if (typeof pool !== "string" || !(SEED_POOLS as readonly string[]).includes(pool)) continue;
    const rating = finite(raw.rating);
    const rd = finite(raw.rd);
    const volatility = finite(raw.volatility);
    const games = finite(raw.games);
    if (rating === null || rd === null || volatility === null || games === null) continue;
    out[pool as SeedPool] = {
      rating,
      rd,
      volatility,
      games,
      peak: finite(raw.peak),
      seededFrom: typeof raw.seededFrom === "string" ? raw.seededFrom : null,
      updatedAt: isoDate(raw.updatedAt),
    };
  }
  return out;
}

function providerRatings(value: unknown): ProviderRatings | null {
  const r = parseRatings(value);
  const out: ProviderRatings = {};
  for (const key of ["bullet", "blitz", "rapid"] as const) {
    const e = r[key];
    if (e) out[key] = { rating: e.rating, games: e.games };
  }
  return out;
}

/**
 * The seed rule's inputs (plan 8.7) from the viewer row: the same values @repo/domain/ratings reads with its own
 * statement (seedInputsOf), so the viewer, the backfill and seedPlayerRatings decide alike. A link whose ratings are
 * not synced yet counts as linked with no pools.
 */
export function seedInputsOfViewer(src: ViewerRatingsSource): SeedInputs {
  const account = (provider: string) => (src.linkedAccounts ?? []).find((a) => a.provider === provider);
  const cc = account("CHESSCOM");
  const li = account("LICHESS");
  const band = src.ratingBand;
  return {
    chesscom: cc ? providerRatings(cc.ratings) : null,
    lichess: li ? providerRatings(li.ratings) : null,
    initialRating: src.initialRating ?? null,
    ratingBand: band != null && Object.prototype.hasOwnProperty.call(RATING_BAND_MIDPOINTS, band) ? (band as RatingBandKey) : null,
  };
}

/** The effective rating per pool: the stored row, else the seed rule, else 1500 / 350 (game-core `effectiveRating`). */
export function viewerRatingsOf(src: ViewerRatingsSource): ViewerRatings {
  const stored = storedRatingsOf(src.gameRatings);
  const inputs = seedInputsOfViewer(src);
  return SEED_POOLS.map((pool) => effectiveRating(pool, stored[pool] ?? null, inputs));
}

/**
 * The headline for the shell, Home and MeData (plan 8.8): the pool with the most rated games, ties to Blitz, seeds
 * counting with 0 games, "1184?" while provisional; null (hidden) when no pool has a row or a seed.
 */
export function ratingHeadline(ratings: ViewerRatings): string | null {
  return headlineLabel(ratings.filter((r) => r.source !== "default").map((r) => ({ pool: r.pool, rating: r.rating, games: r.games })));
}

/** Onboarding is over: the user row says onboarded, or the step reached DONE. */
export function onboardingFinished(o: Pick<MeOnboardingSource, "onboarded" | "step">): boolean {
  return o.onboarded || o.step === "DONE";
}

/** MeData.onboarding (wire enums are lowercase, D4-25). */
export function onboardingViewOf(o: MeOnboardingSource): OnboardingView {
  const minutes = o.dailyMinutes === 5 || o.dailyMinutes === 10 || o.dailyMinutes === 20 ? o.dailyMinutes : null;
  return {
    step: o.step.toLowerCase() as OnboardingView["step"],
    done: o.onboarded,
    ratingBand: o.ratingBand ? (o.ratingBand.toLowerCase() as OnboardingView["ratingBand"]) : null,
    ratingBandSource: o.ratingBandSource,
    initialRating: o.initialRating,
    goals: o.goals.map((g) => g.toLowerCase()) as OnboardingView["goals"],
    dailyMinutes: minutes,
    onboardedAt: o.onboardedAt ? o.onboardedAt.toISOString() : null,
  };
}

/**
 * The served badges for the viewer's `weakness` flag (phase-06 §7.1.5, §8.16): off → P5's `{bankDue, trainDot}` exactly
 * (no key added; the dot is the bank's); on → `weaknessReady` added and `trainDot ||= weaknessReady`. /api/me (below)
 * and R8 (lib/train/badges.server.ts) both serve through it. A badge object without `weaknessReady` (a P5 record or
 * fixture) keeps its own `trainDot` while the flag is off.
 */
export function badgesFor(b: Badges, weaknessOn: boolean): Badges {
  const bankDot = b.bankDue > 0;
  if (!weaknessOn) return { bankDue: b.bankDue, trainDot: b.weaknessReady === undefined ? b.trainDot : bankDot };
  const ready = b.weaknessReady === true;
  return { bankDue: b.bankDue, trainDot: bankDot || ready, weaknessReady: ready };
}

/** MeData from a viewer (copies only the contract's keys, so nothing server-only can leak into the body). */
export function meDataOf(viewer: MeSource, flags: Record<string, boolean>, buildId: string): MeData {
  const e = viewer.entitlement;
  return {
    // P9: with `play-hub-v3` on, the label is our headline pool (plan 4.9 "Shell rating"); off, P1's Chess.com label.
    user: { ...viewer.user, ...(flags["play-hub-v3"] === true && viewer.ratings ? { ratingLabel: ratingHeadline(viewer.ratings) } : {}) },
    entitlement: {
      state: e.state,
      member: e.member,
      entitled: e.entitled,
      paywall: e.paywall,
      planKey: e.planKey,
      interval: e.interval,
      priceCents: e.priceCents,
      status: e.status,
      currentPeriodEnd: e.currentPeriodEnd,
      cancelAtPeriodEnd: e.cancelAtPeriodEnd,
      trial: { ...e.trial },
      paymentIssue: e.paymentIssue ? { ...e.paymentIssue } : null,
      hasBillingPortal: e.hasBillingPortal,
      ...(e.managedBy ? { managedBy: e.managedBy } : {}),
    },
    flags: { ...flags },
    buildId,
    // P4 (phase-04 §7.2): present only when the viewer carries them (always, from the viewer statement). `onboarding`
    // only while onboarding is unfinished: its readers are the steps (FIX-2, plan §9.6 "/api/me growth ≤ +350 B"; the
    // finished view added ~220 B to every member's /api/me and nothing read it; docs/decisions.md FX-18).
    ...(viewer.onboarding && !onboardingFinished(viewer.onboarding) ? { onboarding: onboardingViewOf(viewer.onboarding) } : {}),
    ...(viewer.accounts ? { accounts: viewer.accounts.map((a) => ({ ...a })) } : {}),
    ...(viewer.importRun !== undefined ? { import: viewer.importRun ? { ...viewer.importRun } : null } : {}),
    // P5 (phase-05 §7.3 R8): the nav badges, only while the `train` flag is on (nothing reads them otherwise).
    // P6 (phase-06 §7.1.5 ME-2): `weaknessReady` only while `weakness` is on too (and then `trainDot ||= weaknessReady`);
    // off, the badges are P5's byte for byte.
    ...(viewer.badges && flags.train === true ? { badges: badgesFor(viewer.badges, flags.weakness === true) } : {}),
  };
}

/** The Phase 0 `GET /api/subscription` body, unchanged (plan A6). */
export interface SubscriptionResponse extends EntitlementSummary {
  customerId?: string;
  /** False when BILLING_PAYWALL=off; clients then skip their own gate. */
  paywall: boolean;
  /** True when the next checkout will include the 7-day free trial. */
  trialEligible: boolean;
  /** Kept for older clients; mirrors `entitled` and `subscriptionId`. */
  subscription?: {
    id: string;
    status: string;
    productId: string | null;
    nextBillingDate: string | null;
    planKey: EntitlementSummary["planKey"];
    interval: EntitlementSummary["interval"];
    priceCents: number | null;
  };
}

export function toLegacySubscription(
  summary: EntitlementSummary,
  options: { customerId: string | null | undefined; productId: string | null; paywall: boolean },
): SubscriptionResponse {
  return {
    ...summary,
    customerId: options.customerId ?? undefined,
    paywall: options.paywall,
    trialEligible: !summary.trial.used && !summary.subscriptionId,
    subscription:
      summary.subscriptionId && summary.status
        ? {
            id: summary.subscriptionId,
            status: summary.status,
            productId: options.productId,
            nextBillingDate: summary.currentPeriodEnd,
            planKey: summary.planKey,
            interval: summary.interval,
            priceCents: summary.priceCents,
          }
        : undefined,
  };
}
