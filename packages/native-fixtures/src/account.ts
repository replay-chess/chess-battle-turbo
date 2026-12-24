// The member's account: entitlement and membership (derived by the product's own rules from a billing row), linked
// accounts, imports, profile, statistics, Home and the Play hub.
import { deriveMembershipView, type MembershipRow } from "../../../apps/web/lib/billing/membership-view";
import { membershipOf, type MembershipRecord } from "../../../apps/web/lib/auth/membership";
import { toLegacySubscription } from "../../../apps/web/lib/auth/viewer-dto";
import { buildRatingHistory } from "../../../apps/web/lib/profile/rating-history";
import { assembleStats, bestWinStreak, colourScorePct, type StatsRow } from "../../../apps/web/lib/profile/stats";
import { estimateMinutes } from "@repo/chess-training/labels";
import { playedAtLabel } from "@repo/chess-training/labels";
import { weekKeys, dayKey } from "@repo/chess-training/day";
import type { LinkedAccountView, RunView } from "@repo/contracts/http/accounts";
import type { BillingDetails, MembershipView } from "@repo/contracts/http/billing";
import type { Entitlement, MeData } from "@repo/contracts/http/me";
import type { GameRowDTO } from "@repo/contracts/http/games";
import type { HomeData } from "@repo/contracts/http/home";
import type { WeaknessPayload } from "@repo/contracts/http/weakness";
import type { MilestonesData, PlayerPublic, PlayerStatsDTO, PlayerViewer, RatingHistory } from "@repo/contracts/http/players";
import type { MyProfile } from "@repo/contracts/http/profile";
import type { OnboardingView } from "@repo/contracts/http/onboarding";
import { HERO, LEGENDS, LIBRARY, ratingPoints, ratingState, type LibGame, type Pool } from "./library";
import { bundled, EMAIL, ME, PEOPLE, type Person } from "./people";
import { DONE, initials, progressOf, rowOf } from "./review";
import { graded } from "./grade";
import { bankPage, PUZZLE_ATTEMPTS, TRAINED_DAYS, today, TODAY, WEAKNESS } from "./training";
import { CARDS, type BankCard } from "./bank";
import { DAY_START_HOUR, must, NOW, NOW_ISO, NOW_MS, refOf, TZ, utc, uuidOf } from "./util";

const d = (s: string): Date => new Date(utc(s));

// ── Membership ─────────────────────────────────────────────────────────────────────────────────────────────────
export const CATALOG = { monthly: "prod_monthly", yearly: "prod_yearly", lifetime: "prod_lifetime" };
export const PRICE = { monthly: 500, yearly: 5000, lifetime: 20000 } as const;

const FREE_ROW: MembershipRow = {
  plan: null,
  planInterval: null,
  subscriptionId: null,
  subscriptionStatus: null,
  subscriptionProductId: null,
  currentPeriodEnd: null,
  cancelAtPeriodEnd: false,
  subscriptionUpdatedAt: null,
  trialStartedAt: null,
  trialEndsAt: null,
  role: "USER",
  billingCustomerId: null,
};
/** Joined 28 November with the 7-day trial, first charge 5 December. */
const MEMBER_ROW: MembershipRow = {
  ...FREE_ROW,
  plan: "player",
  planInterval: "month",
  subscriptionId: "sub_fixture",
  subscriptionStatus: "active",
  subscriptionProductId: CATALOG.monthly,
  currentPeriodEnd: d("2027-01-05T10:04"),
  subscriptionUpdatedAt: d("2026-12-05T10:04"),
  trialStartedAt: d("2026-11-28T10:04"),
  trialEndsAt: d("2026-12-05T10:04"),
  billingCustomerId: "cus_fixture",
};
const YEARLY = { planInterval: "year", subscriptionProductId: CATALOG.yearly, currentPeriodEnd: d("2027-12-05T10:04") };
const store = (id: "app_store" | "google_play", plan: "monthly" | "yearly"): Partial<MembershipRow> => ({
  subscriptionId: `${id}:fixture`,
  subscriptionProductId: `${id}:${plan}`,
  billingCustomerId: null,
});

const FIRST_DAY = { trialStartedAt: NOW, trialEndsAt: d("2026-12-31T18:30"), currentPeriodEnd: d("2026-12-31T18:30"), subscriptionUpdatedAt: NOW };

export const ROWS = {
  member: MEMBER_ROW,
  yearly: { ...MEMBER_ROW, ...YEARLY },
  free: FREE_ROW,
  trial: { ...MEMBER_ROW, trialStartedAt: d("2026-12-22T09:12"), trialEndsAt: d("2026-12-29T09:12"), currentPeriodEnd: d("2026-12-29T09:12"), subscriptionUpdatedAt: d("2026-12-22T09:12") },
  cancelling: { ...MEMBER_ROW, cancelAtPeriodEnd: true, subscriptionUpdatedAt: d("2026-12-24T18:29") },
  switching: { ...MEMBER_ROW, ...YEARLY, scheduledPlanKey: "monthly", scheduledChangeAt: YEARLY.currentPeriodEnd },
  paused: { ...MEMBER_ROW, currentPeriodEnd: d("2027-01-20T10:04"), pausedFrom: d("2026-12-20T10:04"), pausedUntil: d("2027-01-20T10:04"), lastPausedAt: d("2026-12-18T19:40") },
  lifetime: { ...MEMBER_ROW, planInterval: "lifetime", subscriptionId: "ord_fixture", subscriptionProductId: CATALOG.lifetime, currentPeriodEnd: null },
  pastDue: { ...MEMBER_ROW, subscriptionStatus: "on_hold", currentPeriodEnd: d("2026-12-27T10:04"), subscriptionUpdatedAt: d("2026-12-23T10:05"), lastPaymentFailedAt: d("2026-12-23T10:05"), lastPaymentFailureReason: "Your bank declined the card." },
  paymentFailed: { ...MEMBER_ROW, subscriptionStatus: "on_hold", currentPeriodEnd: d("2026-12-22T10:04"), subscriptionUpdatedAt: d("2026-12-18T10:05"), lastPaymentFailedAt: d("2026-12-18T10:05"), lastPaymentFailureReason: "Your bank declined the card." },
  /** The trial ended and nothing was ever paid. */
  trialEnded: { ...MEMBER_ROW, plan: null, subscriptionStatus: "expired", trialStartedAt: d("2026-12-10T10:04"), trialEndsAt: d("2026-12-17T10:04"), currentPeriodEnd: d("2026-12-17T10:04"), membershipEndedAt: d("2026-12-17T10:04"), subscriptionUpdatedAt: d("2026-12-17T10:04") },
  expired: { ...MEMBER_ROW, plan: null, subscriptionStatus: "expired", currentPeriodEnd: d("2026-12-19T10:04"), membershipEndedAt: d("2026-12-19T10:04"), subscriptionUpdatedAt: d("2026-12-19T10:04") },
  appStore: { ...MEMBER_ROW, ...YEARLY, ...store("app_store", "yearly") },
  googlePlay: { ...MEMBER_ROW, ...store("google_play", "monthly") },
  /** Right after the first purchase in a store, with the store's 7 free days. */
  appStoreTrial: { ...MEMBER_ROW, ...FIRST_DAY, ...store("app_store", "yearly"), planInterval: "year" },
  googlePlayTrial: { ...MEMBER_ROW, ...FIRST_DAY, ...store("google_play", "monthly") },
} as const satisfies Record<string, MembershipRow>;
export type RowName = keyof typeof ROWS;

export function membership(name: RowName): MembershipView {
  return deriveMembershipView(ROWS[name], NOW, { catalog: CATALOG, pauseMode: "defer", timeZone: TZ, locale: "en-GB", cancelledAt: name === "cancelling" ? d("2026-12-24T18:29") : null, nextRetryAt: name === "pastDue" ? d("2026-12-25T10:05") : null });
}

const membershipFacts = (name: RowName) => membershipOf({ role: "USER", billingCustomerId: null, ...(ROWS[name] as MembershipRow) } as MembershipRecord, { now: NOW, paywallEnabled: true, catalog: CATALOG });
export const entitlement = (name: RowName): Entitlement => membershipFacts(name).entitlement;
/** The body of the older `GET /api/subscription`. */
export function legacySubscription(name: RowName): Record<string, unknown> {
  const { summary } = membershipFacts(name);
  const row: MembershipRow = ROWS[name];
  return toLegacySubscription(summary, { customerId: row.billingCustomerId, productId: row.subscriptionProductId, paywall: true }) as unknown as Record<string, unknown>;
}

export function billingDetails(name: RowName): BillingDetails {
  if (name === "free") return { card: null, invoices: [], degraded: false };
  if (name.startsWith("appStore") || name.startsWith("googlePlay")) return { card: null, invoices: [], degraded: false };
  const yearly = name === "yearly" || name === "switching";
  const failed = name === "pastDue" || name === "paymentFailed";
  const charge = yearly ? PRICE.yearly : PRICE.monthly;
  const text = yearly ? "Coaching · yearly" : "Coaching · monthly";
  const invoices: BillingDetails["invoices"] = [
    ...(failed ? [{ paymentId: "pay_fixture_2", date: (ROWS[name] as MembershipRow).lastPaymentFailedAt?.toISOString() ?? NOW_ISO, description: text, amountCents: charge, currency: "USD", status: "failed" as const, invoiceUrl: null }] : []),
    { paymentId: "pay_fixture_1", date: utc("2026-12-05T10:04"), description: text, amountCents: charge, currency: "USD", status: "paid", invoiceUrl: null },
    { paymentId: "trial-start", date: utc("2026-11-28T10:04"), description: "Trial started · card saved", amountCents: 0, currency: "USD", status: "no_charge", invoiceUrl: null },
  ];
  return { card: { network: "visa", last4: "4242", expMonth: "08", expYear: "2029", declined: failed }, invoices: name === "trial" ? invoices.slice(1).map((i) => ({ ...i, date: utc("2026-12-22T09:12") })) : invoices, degraded: false };
}

// ── Linked accounts and imports ────────────────────────────────────────────────────────────────────────────────
type RunStatus = RunView["status"];
export function run(provider: "chesscom" | "lichess", status: RunStatus, over: Partial<RunView> = {}): RunView {
  const done = status === "done";
  const total = provider === "chesscom" ? 20 : 8;
  return {
    ref: refOf(`run:${provider}:${status}`),
    provider,
    trigger: done ? "daily" : "manual",
    status,
    phase: status === "running" ? "saving" : null,
    seen: total,
    total,
    imported: done ? total : Math.round(total * 0.6),
    skipped: 0,
    analysisQueued: done ? total : Math.round(total * 0.6),
    analysed: done ? total - 2 : Math.round(total * 0.3),
    error: null,
    startedAt: status === "queued" ? null : utc(done ? "2026-12-24T14:55" : "2026-12-24T18:28"),
    finishedAt: done ? utc("2026-12-24T14:56") : null,
    updatedAt: utc(done ? "2026-12-24T14:56" : "2026-12-24T18:30"),
    ...over,
  };
}

const ratingsOf = (rapid: number, blitz: number, bullet: number, k: number) => ({
  bullet: { rating: bullet, best: bullet + 41, games: 96 * k },
  blitz: { rating: blitz, best: blitz + 57, games: 214 * k },
  rapid: { rating: rapid, best: rapid + 22, games: 131 * k },
});

export function account(provider: "chesscom" | "lichess", over: Partial<LinkedAccountView> = {}): LinkedAccountView {
  const chesscom = provider === "chesscom";
  return {
    provider,
    username: chesscom ? "knightowl_88" : "knightowl88",
    displayName: chesscom ? "knightowl_88" : "KnightOwl88",
    avatarUrl: null,
    title: null,
    ratings: chesscom ? ratingsOf(1179, 1088, 951, 1) : ratingsOf(1412, 1340, 1255, 1),
    headline: { timeClass: "rapid", rating: chesscom ? 1179 : 1412 },
    totalRatedGames: 441,
    verified: !chesscom,
    status: "linked",
    autoImport: true,
    lastSyncAt: utc("2026-12-24T14:56"),
    lastSyncOkAt: utc("2026-12-24T14:56"),
    nextAllowedSyncAt: null,
    nextAutoSyncAt: utc("2026-12-25T06:00"),
    importedCount: chesscom ? 20 : 8,
    skippedCount: 0,
    lastError: null,
    run: run(provider, "done"),
    ...over,
  };
}

export const DONE_ONBOARDING: OnboardingView = {
  step: "done",
  done: true,
  ratingBand: "r800_1200",
  ratingBandSource: "chesscom:rapid",
  initialRating: 1179,
  goals: ["stop_blundering", "study_legends"],
  dailyMinutes: 20,
  onboardedAt: utc("2026-11-28T10:06"),
};

/** The flags the apps read; every feature of version 1 is on. */
export const FLAGS: Record<string, boolean> = Object.fromEntries(
  ["account-v3", "admin-v3", "analysis-redirect", "bank-remove", "coach", "coach-feedback", "coach-hint-llm", "coach-legend-chip", "coach-voice", "game-v3", "home", "import-v3", "learn-v3", "live-protocol-v2", "onboarding-v3", "online-legend-pool", "play-hub-v3", "review-lapsed-read", "review-llm-text", "review-share", "review-v3", "shell-v3", "tournaments-v3", "train", "weakness"].map((k) => [k, k !== "admin-v3"]),
);
export const BUILD_ID = "fixture-build";
export const CATALOG_VERSION = "5a1e77e0";

export function me(row: RowName, over: Partial<MeData> = {}): MeData {
  return {
    user: { ref: ME.ref, code: "KNIGHTOWL88", name: ME.username, email: EMAIL, avatarUrl: ME.avatar, role: "user", onboarded: true, ratingLabel: `Rapid ${rating("rapid")}`, timeZone: TZ, storeToken: uuidOf("store-token") },
    entitlement: entitlement(row),
    flags: FLAGS,
    buildId: BUILD_ID,
    onboarding: DONE_ONBOARDING,
    accounts: [
      { provider: "chesscom", username: "knightowl_88", status: "linked", lastSyncAt: utc("2026-12-24T14:56") },
      { provider: "lichess", username: "knightowl88", status: "linked", lastSyncAt: utc("2026-12-24T14:56") },
    ],
    import: null,
    badges: badges(),
    catalogVersion: CATALOG_VERSION,
    ...over,
  };
}

export const badges = (): NonNullable<MeData["badges"]> => ({ bankDue: bankPage().counts.due, trainDot: true, weaknessReady: false });
export const rating = (pool: Pool): number => Math.round(ratingState[pool].rating);

// ── Profile ────────────────────────────────────────────────────────────────────────────────────────────────────
const HEADLINE_POOL: Pool = "rapid";

export function ratingHistory(pool: Pool | "classical" | "daily"): RatingHistory {
  const rows = ratingPoints
    .filter((p) => p.pool === pool)
    .map((p) => {
      const g = must(LIBRARY.find((x) => x.ref === p.ref));
      return { endedAt: new Date(p.at), ratingBefore: g.rating?.before ?? p.rating, ratingAfter: p.rating, gameId: BigInt(LIBRARY.length - LIBRARY.indexOf(g)) };
    });
  return buildRatingHistory({ pool, rows: rows as never, now: NOW, carryOver: null });
}

export function rows(filter: (g: LibGame) => boolean = () => true): GameRowDTO[] {
  return LIBRARY.filter(filter).map(rowOf);
}

const BAND_PHASES: Record<Pool, [number, number, number]> = { bullet: [72, 63, 71], blitz: [74, 66, 78], rapid: [75, 67, 80] };

export function stats(pool: Pool, self = true, name = "You", library: readonly LibGame[] = LIBRARY): PlayerStatsDTO {
  const games = library.filter((g) => g.timeClass === pool);
  const people = games.filter((g) => g.opponent.botElo === null);
  const done = games.filter((g) => g.status === "done");
  const wins = games.filter((g) => g.result === "win");
  const best = wins.filter((g) => people.includes(g) && g.opponent.rating !== null).sort((a, b) => (b.opponent.rating ?? 0) - (a.opponent.rating ?? 0))[0];
  const history = [...games].reverse().map((g, i) => ({ result: g.result.toUpperCase() as "WIN", endedAt: new Date(g.playedAt), gameId: i, color: g.you }));
  const rated = people.flatMap((g) => (g.opponent.rating === null ? [] : [g.opponent.rating]));
  const row: StatsRow = {
    games: games.length,
    wins: wins.length,
    draws: games.filter((g) => g.result === "draw").length,
    losses: games.filter((g) => g.result === "loss").length,
    pending: games.filter((g) => g.status === "running" || g.status === "queued").length,
    phases: done.map((g) => {
      const { result } = graded(g);
      return { pa: result.phaseAccuracy[g.you] as unknown as number[], st: null };
    }),
    bestWin: best ? { opponent: best.opponent.name, rating: best.opponent.rating ?? 0, gameRef: best.ref, at: new Date(best.playedAt) } : null,
    bestStreak: bestWinStreak(history),
    avgOpponent: rated.length ? Math.round(rated.reduce((a, b) => a + b, 0) / rated.length) : null,
    whitePct: colourScorePct(history, "w"),
    blackPct: colourScorePct(history, "b"),
  };
  const state = ratingState[pool];
  return assembleStats(row, {
    pool,
    headlineRating: games.length ? rating(pool) : null,
    bandPhaseAccuracy: BAND_PHASES[pool],
    highest: !games.length ? null : { rating: Math.round(Math.max(state.peak ?? 0, state.rating)), at: new Date(state.peakAt) },
    bestWinTitle: best?.legend?.title ?? best?.opening?.name ?? null,
    subject: { self, name },
  });
}

const item = (kind: string, title: string, o: Partial<MilestonesData["achieved"][number]> = {}): MilestonesData["achieved"][number] => ({ kind, key: "", title, detail: null, fen: null, href: null, progress: 1, target: 1, achievedAt: null, ...o });

export function milestones(): MilestonesData {
  const opera = must(LIBRARY.find((g) => g.key === "opera"));
  const peak = ratingState.rapid;
  return {
    achieved: [
      item("MATE_LIKE_LEGEND", "Mate like Morphy", { key: "opera-game", detail: `Opera Game position, move ${Math.ceil((opera.pool.startPly + opera.pool.moves.length) / 2)}`, fen: must(opera.replay.fens.at(-1)), href: `/review/${opera.ref}`, achievedAt: opera.playedAt }),
      item("RATING_PEAK", `New rapid peak ${Math.round(peak.peak ?? peak.rating)}`, { key: "rapid", href: "/profile", achievedAt: peak.peakAt }),
      item("STREAK_7", "7-day training streak", { progress: 7, target: 7, achievedAt: utc("2026-12-05T19:06") }),
      item("REVIEWS_10", "10 reviewed games", { progress: 10, target: 10, achievedAt: utc("2026-12-02T20:12") }),
      item("FIRST_REVIEW", "First review", { achievedAt: utc("2026-11-28T10:21") }),
    ],
    next: [
      item("REVIEWS_50", "50 reviewed games", { progress: DONE.filter((g) => progressOf(g).completedAt !== null).length, target: 50 }),
      item("BANK_FIXED_25", "25 mistakes fixed", { progress: CARDS.filter((c) => c.mastery >= 5).length, target: 25 }),
      item("STREAK_30", "30-day training streak", { progress: today().streak.current, target: 30 }),
    ],
  };
}

const card = (p: Person, rapid = p.rapid): PlayerPublic["player"] => ({
  username: p.username,
  displayName: p.name,
  initials: initials(p.username),
  avatarUrl: p.avatar,
  headline: { label: "Rapid", rating: rapid },
  bio: null,
  countryCode: null,
  joinedAt: utc("2026-09-14T08:00"),
  visibility: "public",
  ratings: {
    bullet: { rating: p.bullet, peak: p.bullet + 36, games: 40, provisional: false },
    blitz: { rating: p.blitz, peak: p.blitz + 52, games: 118, provisional: false },
    rapid: { rating: rapid, peak: rapid + 28, games: 74, provisional: false },
  },
  gamesTotal: 232,
  gamesImported: 0,
  linked: [],
  ref: p.ref,
});

export const BIO = "Attacking chess, mostly rapid. Learning the endgame.";

export function ownProfile(): PlayerPublic {
  const of = (pool: Pool) => ({ rating: rating(pool), peak: Math.round(Math.max(ratingState[pool].peak ?? 0, ratingState[pool].rating)), games: ratingState[pool].games, provisional: false });
  const top = WEAKNESS.top[0];
  return {
    player: {
      ...card(ME),
      headline: { label: "Rapid", rating: rating("rapid") },
      bio: BIO,
      countryCode: "GB",
      joinedAt: utc("2026-11-28T10:04"),
      ratings: { bullet: of("bullet"), blitz: of("blitz"), rapid: of("rapid") },
      gamesTotal: LIBRARY.length,
      gamesImported: LIBRARY.filter((g) => g.source !== "replay").length,
      linked: [
        { provider: "chesscom", username: "knightowl_88", rating: 1179 },
        { provider: "lichess", username: "knightowl88", rating: 1412 },
      ],
    },
    access: "full",
    overview: {
      defaultPool: HEADLINE_POOL,
      ratingHistory: ratingHistory(HEADLINE_POOL),
      recentGames: rows().slice(0, 6),
      strengths: top
        ? { costsMost: `${top.label.toLowerCase()} in the middlegame`, clock: (WEAKNESS.breakdown?.clock?.sentence ?? "No clock pattern yet.").slice(0, 80), strength: (WEAKNESS.breakdown?.strengths[0] ?? "Keep playing: your strengths show after more games.").slice(0, 80), href: "/train/weakness" }
        : null,
      strengthsProgress: { analysed: DONE.length, needed: 20 },
      milestones: milestones().achieved.slice(0, 4),
    },
    states: { newUser: false, notLinked: false },
  };
}

/** Someone else's public page. Their recent games are their side of the games against the member. */
export function publicProfile(p: Person): PlayerPublic {
  const against = LIBRARY.filter((g) => g.opponent.person?.ref === p.ref);
  const base = card(p);
  const points: [number, number][] = [-72, -58, -44, -33, -21, -12, -5, -1].map((day, i) => [Math.floor((NOW_MS + day * 86_400_000) / 1000), base.headline ? base.headline.rating - 62 + [0, 14, 5, 26, 38, 30, 51, 62][i]! : 0]);
  const last = must(points.at(-1));
  return {
    player: { ...base, bio: p === PEOPLE.tal ? "Sacrifice first, count later." : null },
    access: "full",
    overview: {
      defaultPool: "rapid",
      ratingHistory: { pool: "rapid", points, first: must(points[0])[1], last: last[1], peak: last[1], peakAt: new Date(last[0] * 1000).toISOString(), delta: last[1] - must(points[0])[1], aria: `rapid rating over 90 days, from ${must(points[0])[1]} to ${last[1]}, peak ${last[1]}` },
      recentGames: against.slice(0, 6).map((g) => theirRow(g)),
      strengths: null,
      strengthsProgress: { analysed: 0, needed: 20 },
      milestones: [item("RATING_PEAK", `New rapid peak ${last[1]}`, { key: "rapid", achievedAt: new Date(last[0] * 1000).toISOString() })],
    },
    states: { newUser: false, notLinked: true },
  };
}

const FLIP = { win: "loss", loss: "win", draw: "draw" } as const;
/** A game row from the opponent's side: no review data (that belongs to the member). */
export function theirRow(g: LibGame): GameRowDTO {
  const r = rowOf(g);
  return {
    ...r,
    color: g.you === "w" ? "b" : "w",
    result: FLIP[g.result],
    opponent: { name: ME.username, rating: g.yourRating, kind: "member" },
    headline: null,
    ratingDelta: g.rating ? g.rating.opponentAfter - g.rating.opponentBefore : null,
    analysisStatus: "none",
    momentsCount: 0,
    accuracy: null,
    hasComparison: false,
  };
}

export function viewerOf(p: Person): PlayerViewer {
  if (p === ME) return { relation: "self", access: "full", canChallenge: false, blocked: false, presenceTicket: null, h2h: null };
  const games = LIBRARY.filter((g) => g.opponent.person?.ref === p.ref);
  const last = games[0];
  const n = (r: string) => games.filter((g) => g.result === r).length;
  return {
    relation: "member",
    access: "full",
    canChallenge: true,
    blocked: false,
    presenceTicket: null,
    h2h: last
      ? {
          w: n("win"),
          d: n("draw"),
          l: n("loss"),
          recent: games.slice(0, 5).map((g) => ({ gameRef: g.ref, playedAt: g.playedAt })),
          last: { gameRef: last.ref, summary: `Last game ${playedAtLabel(new Date(last.playedAt), NOW, TZ).toLowerCase()}: ${last.result === "win" ? "you won" : last.result === "loss" ? "you lost" : "a draw"}`, playedAt: last.playedAt, href: `/review/${last.ref}` },
        }
      : null,
  };
}

export const myProfile = (over: Partial<MyProfile> = {}): MyProfile => ({ username: ME.username, displayName: ME.name, initials: initials(ME.username), bio: BIO, countryCode: "GB", visibility: "public", avatarUrl: ME.avatar, headlineRating: `Rapid ${rating("rapid")}`, usernameChangeableAt: null, ...over });

// ── Home ───────────────────────────────────────────────────────────────────────────────────────────────────────
export function week(library: readonly LibGame[] = LIBRARY): HomeData["week"] {
  const keys = weekKeys(TODAY);
  const monday = Date.parse(`${keys[0]}T00:00:00Z`);
  const mine = library.filter((g) => Date.parse(g.playedAt) >= monday);
  const played = new Set(mine.map((g) => dayKey(new Date(g.playedAt), TZ, DAY_START_HOUR)));
  const trained = new Set(TRAINED_DAYS);
  const days = keys.map((k) => k <= TODAY && (played.has(k) || trained.has(k)));
  return { days, games: mine.length, puzzles: PUZZLE_ATTEMPTS.filter((a) => a.day >= must(keys[0])).length, aria: "Played Monday to Thursday this week" };
}

/** What a member's screens are made of. */
export type World = { library: readonly LibGame[]; cards: readonly BankCard[]; weakness: WeaknessPayload };
const DEFAULT_WORLD: World = { library: LIBRARY, cards: CARDS, weakness: WEAKNESS };

export function home(over: Partial<HomeData> = {}, world: World = DEFAULT_WORLD): HomeData {
  const bank = bankPage(world.cards);
  const t = today(world.cards);
  const k = must(must(graded(HERO).content.moments[0]).ply);
  const wk = week(world.library);
  const monday = Date.parse(`${must(weekKeys(TODAY)[0])}T00:00:00Z`);
  const first = ratingPoints.filter((p) => p.pool === HEADLINE_POOL && Date.parse(p.at) >= monday).map((p) => must(LIBRARY.find((g) => g.ref === p.ref)).rating?.before)[0];
  const top = world.weakness.top[0];
  const row = rowOf(HERO);
  const startPly = HERO.pool.startPly;
  return {
    serverNow: NOW_ISO,
    state: "populated",
    greeting: { part: "evening", name: ME.username },
    stats: { gamesThisWeek: wk.games, ratingLabel: { headline: `Rapid ${rating("rapid")}`, week: first === undefined ? null : `Rapid ${Math.round(first)} → ${rating("rapid")} since Monday` } },
    continue: {
      kind: "moments",
      gameRef: HERO.ref,
      fen: must(HERO.replay.fens[k]),
      orient: HERO.you,
      lastMove: k > 0 ? [must(HERO.replay.uci[k - 1]).slice(0, 2), must(HERO.replay.uci[k - 1]).slice(2, 4)] : null,
      opponent: HERO.opponent.name,
      opponentRating: HERO.opponent.rating,
      result: HERO.result,
      endMove: Math.floor((startPly + HERO.pool.moves.length - 1) / 2) + 1,
      openingName: HERO.opening?.name ?? null,
      whenLabel: playedAtLabel(new Date(HERO.playedAt), NOW, TZ),
      keyMomentCount: row.momentsCount,
      accuracy: row.accuracy,
      analysis: { status: "done", done: HERO.pool.moves.length, total: HERO.pool.moves.length },
    },
    startHere: null,
    bank: {
      due: bank.counts.due,
      total: bank.counts.all,
      estMin: estimateMinutes({ bank: bank.counts.due }),
      topTheme: top ? { label: top.label, n: top.inBank, source: "weakness" } : null,
      thumbs: t.due.preview.map(({ cardRef, fen, orient, label }) => ({ cardRef, fen, orient, label })),
      nextBatch: t.nextBatch,
    },
    week: wk,
    recent: world.library.slice(0, 8).map((g) => {
      const r = rowOf(g);
      return { gameRef: g.ref, result: g.result, opponent: r.opponent.name.slice(0, 40), opponentRating: r.opponent.rating, chip: r.headline, dateLabel: playedAtLabel(new Date(g.playedAt), NOW, TZ) };
    }),
    import: null,
    hasLinkedAccount: true,
    ...over,
  };
}

/** Home of a member without a single game: the Opera Game invites to the first one. */
export function newHome(over: Partial<HomeData> = {}): HomeData {
  return {
    serverNow: NOW_ISO,
    state: "new_user",
    greeting: { part: "evening", name: ME.username },
    stats: { gamesThisWeek: 0, ratingLabel: null },
    continue: null,
    startHere: {
      href: "/play/legend/opera-game?entry=home",
      fen: must(LIBRARY.find((g) => g.legend === LEGENDS.opera)).pool.startFen,
      orient: "w",
      title: "Play Your First Legend Position",
      blurb: "Paris, 1858. Morphy is White and two pieces ahead in development. Study it for 30 seconds, then play it out against someone at your level.",
      ariaLabel: "Morphy's Opera Game, move 10. White to move.",
    },
    bank: { due: 0, total: 0, estMin: 0, topTheme: null, thumbs: [], nextBatch: null },
    week: { days: [false, false, false, false, false, false, false], games: 0, puzzles: 0, aria: "No games yet this week" },
    recent: [],
    import: null,
    hasLinkedAccount: false,
    ...over,
  };
}

export { bundled };
