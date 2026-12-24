// The states of an account and its membership. All of them stand on member-default and change only what differs.
import type { EndpointId } from "@repo/contracts/http/registry";
import type { SubscriptionReason } from "@repo/contracts/http/codes";
import * as A from "../account";
import * as Coach from "../coach";
import * as Empty from "../empty";
import * as Misc from "../misc";
import { ME } from "../people";
import * as T from "../tournaments";
import * as Train from "../training";
import { NOW_ISO, utc } from "../util";
import { ENDPOINTS, Scenario, SIGNED_IN, SIGNED_OUT } from "../writer";
import { CLIENT_IDS } from "./client";
import { billingReads, purchaseRoutes } from "./member-default";

const POOLS = ["bullet", "blitz", "rapid"] as const;
const WEB_ACTIONS: EndpointId[] = ["subscription.cancel", "subscription.resume", "subscription.pause", "subscription.changePlan", "subscription.changePlan.cancel", "subscription.changePlan.preview", "subscription.paymentMethod", "billing.portal"];

/** What answers 402 without a membership: every `auth: "member"` endpoint and the reads whose handler checks it. */
const MEMBER_IDS: EndpointId[] = [
  ...ENDPOINTS.filter((e) => e.auth === "member").map((e) => e.id as EndpointId),
  "me.games" as const, "games.detail" as const, "review.get" as const, "review.status" as const, "review.completeView" as const, "review.legend" as const, "review.pgn" as const,
].filter((id) => CLIENT_IDS.has(id));

/** 402 for everything members have. With several reasons, a repeated call gets the next one. */
export function denyMember(s: Scenario, ...reasons: SubscriptionReason[]): void {
  const denial = (reason: SubscriptionReason) => ({ name: `402_${reason}`, code: "subscription_required" as const, reason, details: { upgradeUrl: reason === "trial_available" ? "/pricing?reason=required" : "/pricing?reason=ended" } });
  s.failInTurn(MEMBER_IDS, reasons.map(denial));
}

const NONE = { active: false, inTrial: false, periodEnd: null, managedBy: null };
const deletion = (row: A.RowName, counts: Record<string, number>) => {
  const e = A.entitlement(row);
  const membership = e.member ? { active: true, inTrial: e.trial.active, periodEnd: e.currentPeriodEnd, managedBy: e.managedBy ?? "web" } : NONE;
  return Misc.deletionPreview({ ...(Object.keys(counts).length ? { counts } : {}), membership });
};

/** Everything a person without games, imports or puzzles sees. */
function nothingYet(s: Scenario, joinedAt: string): void {
  const profile = Empty.emptyProfile(false);
  const fresh = { ...profile, player: { ...profile.player, joinedAt } };
  s.ok("me.games", [], { meta: { nextCursor: null, filteredTotal: 0, counts: { all: 0, replay: 0, chesscom: 0, lichess: 0 } } });
  s.ok("me.preferences.get", Misc.FRESH_PREFS);
  s.ok("me.preferences.update", { ...Misc.FRESH_PREFS, version: 1, updatedAt: NOW_ISO }, { echo: [{ op: "merge", from: "patch", into: "data.prefs" }] });
  s.ok("me.profile.get", A.myProfile({ bio: null, headlineRating: null, countryCode: null }));
  s.ok("me.profile.overview", fresh);
  s.ok("players.get", fresh, { params: { username: ME.username } });
  s.ok("players.games", [], { params: { username: ME.username }, meta: { nextCursor: null, total: 0 } });
  s.ok("me.milestones", Empty.emptyMilestones());
  s.ok("players.milestones", Empty.emptyMilestones(), { params: { username: ME.username } });
  for (const pool of POOLS) {
    s.ok("me.stats", A.stats(pool, true, "You", []), { query: { pool } });
    s.ok("me.ratingHistory", Empty.emptyHistory(pool), { query: { pool } });
  }
  s.ok("me.stats", A.stats("rapid", true, "You", []));
  s.ok("me.ratingHistory", Empty.emptyHistory("rapid"));
  s.ok("players.viewer", { relation: "member", access: "full", canChallenge: true, blocked: false, presenceTicket: null, h2h: null });
  s.ok("players.viewer", A.viewerOf(ME), { params: { username: ME.username } });
  s.ok("accounts.list", { items: [] });
  s.ok("import.status", { runs: [], firstReview: null });
  s.ok("me.push.list", { ...Misc.PUSH_LIST, items: [] });
  s.ok("me.export.get", Misc.exportState("none"));
  s.ok("me.blocks.list", [], { meta: { nextCursor: null } });
  s.ok("me.tournaments", { items: [] });
  const others = T.ARENAS.filter((a) => !a.joined && a.host?.ref !== ME.ref);
  for (const tab of ["live", "upcoming", "finished"] as const) s.ok("tournaments.list", T.list(tab, others), { query: { tab }, meta: { nextCursor: null } });
}

const freshMe = (row: A.RowName, over: Parameters<typeof A.me>[1] = {}) => {
  const me = A.me(row, { accounts: [], badges: { bankDue: 0, trainDot: false, weaknessReady: false }, ...over });
  return { ...me, user: { ...me.user, ratingLabel: null } };
};

export function empty(): Scenario {
  const s = new Scenario("empty", "A member on day three: no game, no import, no card yet", "member-default");
  s.ok("me.get", freshMe("trial"));
  billingReads(s, "trial");
  nothingYet(s, utc("2026-12-22T09:06"));
  s.ok("me.deletionPreview", deletion("trial", { games: 0, mistakes: 0, linkedAccounts: 0 }));
  s.ok("me.badges", { bankDue: 0, trainDot: false, weaknessReady: false });
  s.ok("home.get", A.newHome());
  s.ok("play.hub", Empty.emptyHub());
  s.ok("play.legend.resume", { gameRef: null });
  s.ok("train.today", Empty.emptyToday());
  s.ok("train.bank", Empty.emptyBank(false), { meta: { nextCursor: null, complete: true } });
  s.ok("train.weakness.get", Empty.emptyWeakness());
  s.ok("train.themes", { options: Train.themeOptions().map((t) => ({ ...t, pct: null })), rating: 1100 });
  const none = Train.session("daily", [], { key: "none", empty: "nothing_matches" });
  s.ok("train.sessions.create", none);
  s.ok("train.sessions.create", Train.session("weakness", [], { key: "none-weakness", empty: "nothing_matches" }), { body: { kind: "weakness" } });
  s.ok("learn.progress", { legends: [] });
  s.ok("coach.context", Coach.emptyGeneral());
  s.ok("coach.context", Coach.emptyGeneral(), { query: { scope: "general" } });
  s.ok("coach.threads.messages", { items: [], nextCursor: null });
  s.raw("GET", "/api/me/games/export.pgn", { status: 200, headers: { "content-type": "application/x-chess-pgn; charset=utf-8" }, body: "" });
  return s;
}

const waitingRun = (provider: "chesscom" | "lichess") => A.run(provider, "waiting_for_membership", { trigger: "initial", phase: null, seen: 0, total: null, imported: 0, analysisQueued: 0, analysed: 0, startedAt: null, finishedAt: null, updatedAt: NOW_ISO });
const waitingAccount = (provider: "chesscom" | "lichess") => A.account(provider, { status: "waiting_for_membership", lastSyncAt: null, lastSyncOkAt: null, nextAutoSyncAt: null, importedCount: 0, run: waitingRun(provider) });

export function newUser(): Scenario {
  const s = new Scenario("new-user", "Just signed up: onboarding at the first step, no membership", "empty");
  const start = Empty.FRESH_ONBOARDING;
  const after = { ...start, step: "confirm" as const, ratingBand: "r800_1200" as const, ratingBandSource: "chesscom:rapid", initialRating: 1179 };
  s.ok("me.get", freshMe("free", { onboarding: start, user: { ...A.me("free").user, onboarded: false } }));
  s.ok("me.onboarding", { onboarding: start, timeZone: "Europe/London" }, { echo: [{ op: "merge", from: "", into: "data.onboarding" }] });
  s.ok("me.onboarding", { onboarding: { ...A.DONE_ONBOARDING, onboardedAt: NOW_ISO }, timeZone: "Europe/London" }, { body: { complete: true } });
  s.ok("accounts.chesscom.lookup", Misc.lookup("chesscom"));
  s.ok("accounts.chesscom.link", { account: waitingAccount("chesscom"), run: waitingRun("chesscom"), onboarding: after });
  s.ok("accounts.lichess.exchange", { account: waitingAccount("lichess"), run: waitingRun("lichess"), onboarding: { ...after, ratingBand: "r1200_1600", ratingBandSource: "lichess:rapid", initialRating: 1412 } });
  s.ok("import.status", { runs: [], firstReview: null }, { then: [{ runs: [waitingRun("chesscom")], firstReview: null }] });
  billingReads(s, "free");
  purchaseRoutes(s, "appStoreTrial", "googlePlayTrial");
  s.failAll(WEB_ACTIONS, "409_no-membership", "conflict", { reason: "not_active", message: "You have no membership to change." });
  s.ok("me.deletionPreview", deletion("free", { games: 0, mistakes: 0, linkedAccounts: 0 }));
  denyMember(s, "trial_available");
  return s;
}

export function nonMember(): Scenario {
  const s = new Scenario("non-member", "Signed in, tapped Not Now on the plan step: bot games on the phone, Learn, profile, paywall cards", "new-user", { ...SIGNED_IN, planSkipped: true });
  const onboarding = { ...A.DONE_ONBOARDING, step: "plan" as const, done: false, onboardedAt: null };
  s.ok("me.get", freshMe("free", { onboarding, accounts: [{ provider: "chesscom", username: "knightowl_88", status: "waiting_for_membership" as never, lastSyncAt: null }], user: { ...A.me("free").user, onboarded: false } }));
  s.ok("me.onboarding", { onboarding, timeZone: "Europe/London" }, { echo: [{ op: "merge", from: "", into: "data.onboarding" }] });
  s.ok("accounts.list", { items: [waitingAccount("chesscom")] });
  s.ok("import.status", { runs: [waitingRun("chesscom")], firstReview: null });
  s.ok("me.deletionPreview", deletion("free", { games: 0, mistakes: 0, linkedAccounts: 1 }));
  for (const a of T.ARENAS) s.ok("tournaments.me", T.myState({ ...a, joined: false }, { entitled: false, isHost: false }), { params: { slug: a.slug } });
  return s;
}

/** A membership that is over or on hold, on top of the member's own history. */
function withoutAccess(name: string, title: string, row: A.RowName, reason: SubscriptionReason): Scenario {
  const s = new Scenario(name, title, "member-default");
  s.ok("me.get", A.me(row, { badges: { bankDue: 0, trainDot: false, weaknessReady: false } }));
  billingReads(s, row);
  s.ok("me.deletionPreview", deletion(row, {}));
  for (const a of T.ARENAS) s.ok("tournaments.me", T.myState(a, { entitled: false }), { params: { slug: a.slug } });
  denyMember(s, reason);
  return s;
}

export function lapsed(): Scenario {
  const s = withoutAccess("lapsed", "Membership ended on 19 December: history is kept, member screens show the paywall", "expired", "expired");
  s.failAll(WEB_ACTIONS, "409_no-membership", "conflict", { reason: "ended", message: "This membership has ended." });
  purchaseRoutes(s, "appStore", "googlePlay");
  return s;
}

export function trialEnded(): Scenario {
  const s = withoutAccess("trial-ended", "The trial ended a week ago and was never paid", "trialEnded", "trial_used");
  s.failAll(WEB_ACTIONS, "409_no-membership", "conflict", { reason: "ended", message: "This membership has ended." });
  purchaseRoutes(s, "appStore", "googlePlay");
  return s;
}

export function paused(): Scenario {
  const s = withoutAccess("paused", "Membership paused until 20 January", "paused", "paused");
  s.ok("subscription.resume", { membership: A.membership("member"), message: "Welcome back. Your membership is active again." });
  return s;
}

export function paymentFailed(): Scenario {
  const s = withoutAccess("payment-failed", "The renewal failed and the days of grace are over: no access until the card is updated", "paymentFailed", "payment_failed");
  s.error("billing.checkout", "payment_update_required", { details: { portalUrl: "/api/customer-portal" } });
  return s;
}

export function paymentProblem(): Scenario {
  const s = new Scenario("payment-problem", "The renewal failed: a banner, and full access until 27 December", "member-default");
  s.ok("me.get", A.me("pastDue"));
  billingReads(s, "pastDue");
  s.ok("me.deletionPreview", deletion("pastDue", {}));
  s.error("billing.checkout", "payment_update_required", { details: { portalUrl: "/api/customer-portal" } });
  return s;
}

export function trial(): Scenario {
  const s = new Scenario("trial", "In the free trial until 29 December", "member-default");
  s.ok("me.get", A.me("trial"));
  billingReads(s, "trial");
  s.ok("me.deletionPreview", deletion("trial", {}));
  s.ok("coach.context", Coach.generalContext({ quota: Coach.quota("trial") }), { query: { scope: "general" } });
  return s;
}

/** A membership bought in a store: only the store can change it. */
function storeMember(name: string, title: string, row: "appStore" | "googlePlay", store: "app_store" | "google_play"): Scenario {
  const s = new Scenario(name, title, "member-default");
  s.ok("me.get", A.me(row));
  billingReads(s, row);
  s.failAll(WEB_ACTIONS, "409_managed-by-store", "conflict", { reason: "managed_by_store", details: { managedBy: store }, message: store === "app_store" ? "The App Store manages this membership." : "Google Play manages this membership." });
  s.error("billing.checkout", "already_subscribed");
  purchaseRoutes(s, "appStore", "googlePlay");
  s.ok("me.deletionPreview", deletion(row, {}));
  return s;
}
export const storeMemberIos = () => storeMember("store-member-ios", "Yearly membership bought in the App Store", "appStore", "app_store");
export const storeMemberAndroid = () => storeMember("store-member-android", "Monthly membership bought on Google Play", "googlePlay", "google_play");

export function signedOut(): Scenario {
  const s = new Scenario("signed-out", "No account: legends, openings, lessons, tournaments, shared links and help", "member-default", SIGNED_OUT);
  const ids = ENDPOINTS.filter((e) => e.auth === "user" || e.auth === "member" || e.auth === "owner").map((e) => e.id as EndpointId).filter((id) => CLIENT_IDS.has(id));
  s.failAll(ids, "401", "unauthorized");
  s.ok("consent.get", { consent: null });
  return s;
}
