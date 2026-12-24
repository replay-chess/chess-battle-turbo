// Scenarios in which the server says no: one with the errors each screen can really get, one per status for "what if
// everything fails", maintenance, and an app that is too old.
import { SUBSCRIPTION_REASONS, type ErrorCode } from "@repo/contracts/http/codes";
import type { EndpointId } from "@repo/contracts/http/registry";
import { quota } from "../coach";
import * as Misc from "../misc";
import { days, isoAt, must, NOW_ISO, refOf } from "../util";
import { ENDPOINTS, Scenario } from "../writer";
import { denyMember } from "./account-states";
import { CLIENT_IDS } from "./client";

type Failure = { code: ErrorCode; reason?: string; details?: Record<string, unknown>; fields?: Record<string, string>; message?: string; retryAfterSec?: number };
const fail = (code: ErrorCode, o: Omit<Failure, "code"> = {}): Failure => ({ code, ...o });
const conflict = (reason: string, details?: Record<string, unknown>): Failure => fail("conflict", { reason, ...(details ? { details } : {}) });
const down = fail("internal");
const lost = fail("not_found");
const slow = (retryAfterSec: number): Failure => fail("rate_limited", { retryAfterSec });
const live = refOf("live:friend");

const fairUse = (scope: "day" | "month"): Failure => {
  const { resetsAt } = quota(scope);
  return fail("fair_use_limit", { details: { resetsAt, scope }, retryAfterSec: Math.round((Date.parse(must(resetsAt)) - Date.parse(NOW_ISO)) / 1000) });
};

/** What an app needs to reach a screen at all. These keep their good answer in every failing scenario. */
export const KEPT: ReadonlySet<string> = new Set(["me.get", "me.badges", "me.preferences.get", "socket-token.get", "system.notice", "health.get", "consent.get", "push.clicked", "me.pushDevices.delete"]);

/** Endpoint → its errors, in the order in which repeated calls get them. */
const FAILURES: Partial<Record<EndpointId, Failure[]>> = {
  "home.get": [down],
  "me.games": [down],
  "me.games.exportPgn": [slow(60)],
  "me.games.reviewBatch": [slow(45)],
  "games.detail": [lost],
  "games.create": [fail("illegal_position"), conflict("already_in_game", { gameRef: live }), slow(20)],
  "games.checkpoint": [conflict("rev_gap")],
  "games.complete": [fail("illegal_moves"), conflict("already_completed")],
  "games.pgn": [lost],
  "review.get": [lost],
  "review.status": [down],
  "review.completeView": [conflict("analysis_not_done")],
  "review.complete": [conflict("analysis_not_done")],
  "review.progress": [conflict("analysis_not_done")],
  "review.moment": [conflict("analysis_not_done"), lost],
  "review.analyse": [conflict("skipped"), conflict("already_running")],
  "review.retry": [fail("gone", { message: "This game cannot be analysed." }), conflict("not_failed")],
  "review.legend": [down],
  "review.legend.compute": [conflict("already_ready"), fail("gone")],
  "review.pgn": [lost],
  "share.create": [conflict("analysis_not_done")],
  "share.update": [lost],
  "share.revoke": [lost],
  "share.get": [fail("gone", { reason: "revoked", message: "This review is no longer shared." })],
  "coach.context": [down],
  "coach.suggestions": [down],
  "coach.threads.messages": [lost],
  "coach.messages.get": [lost],
  "coach.messages.create": [
    fail("forbidden", { reason: "ai_permission_required", details: { version: 1 }, message: "Allow the AI coach before you ask it a question." }),
    fairUse("day"),
    fairUse("month"),
    fail("in_flight"),
    conflict("analysis_not_done"),
    fail("illegal_moves"),
    slow(12),
  ],
  "coach.messages.retry": [conflict("not_retryable")],
  "coach.messages.feedback": [lost],
  "coach.messages.stop": [lost],
  "coach.hint": [slow(15)],
  "train.today": [down],
  "train.bank": [down],
  "train.themes": [down],
  "train.prefs.get": [down],
  "train.prefs": [fail("validation_failed", { reason: "new_per_day_above_cap", fields: { newPerDay: "Use no more than 10." } })],
  "train.sessions.create": [slow(30)],
  "train.sessions.get": [lost],
  "train.sessions.extend": [conflict("session_ended")],
  "train.sessions.end": [down],
  "train.attempts": [down, slow(5)],
  "train.cards.skip": [lost],
  "train.cards.remove": [lost],
  "train.weakness.get": [down],
  "train.weakness.recompute": [slow(540)],
  "train.weakness.seen": [down],
  "catalog.legends": [down],
  "catalog.legends.get": [lost],
  "catalog.lessons.list": [down],
  "catalog.positions.list": [down],
  "catalog.positions.get": [lost],
  "catalog.openings.list": [slow(10)],
  "catalog.openings.get": [lost],
  "catalog.openings.index": [down],
  "learn.progress": [down],
  "learn.lessons.get": [lost],
  "learn.lessons.progress": [conflict("content_version_mismatch", { contentVersion: 2 })],
  "learn.openings.drill": [conflict("drill_not_available")],
  "play.hub": [down],
  "play.legend.resume": [down],
  "practice.context": [lost],
  "challenges.create": [slow(60)],
  "challenges.get": [fail("gone", { reason: "expired", message: "This challenge has expired." }), fail("gone", { reason: "cancelled" }), fail("gone", { reason: "declined" }), fail("gone", { reason: "creator_unavailable" })],
  "challenges.accept": [conflict("already_in_game", { gameRef: live }), conflict("own_link"), conflict("already_started", { gameRef: live }), fail("gone", { reason: "expired" })],
  "challenges.decline": [conflict("own_link")],
  "challenges.cancel": [conflict("already_started", { gameRef: live })],
  "shared-positions.create": [conflict("live_game"), fail("illegal_position")],
  "shared-positions.get": [fail("gone", { reason: "revoked", message: "This position is no longer shared." })],
  "shared-positions.revoke": [lost],
  "tournaments.list": [down],
  "tournaments.get": [lost],
  "tournaments.participants": [down],
  "tournaments.standings": [down],
  "tournaments.results": [conflict("not_finished")],
  "tournaments.results.me": [conflict("not_finished")],
  "tournaments.me": [down],
  "tournaments.invite": [lost],
  "tournaments.join": [conflict("tournament_full"), conflict("registration_closed"), fail("forbidden", { reason: "invite_required" }), conflict("already_in_game", { gameRef: live })],
  "tournaments.leave": [conflict("already_started")],
  "tournaments.start": [conflict("not_enough_players"), fail("forbidden", { reason: "not_host" })],
  "tournaments.end": [fail("forbidden", { reason: "not_host" }), conflict("already_ended")],
  "me.tournaments": [down],
  "players.get": [lost],
  "players.games": [fail("forbidden", { reason: "profile_private", message: "This profile is private." })],
  "players.stats": [fail("forbidden", { reason: "profile_private", message: "This profile is private." })],
  "players.ratingHistory": [fail("forbidden", { reason: "profile_private", message: "This profile is private." })],
  "players.milestones": [fail("forbidden", { reason: "profile_private", message: "This profile is private." })],
  "players.viewer": [down],
  "players.search": [slow(10)],
  "me.players.search": [slow(10)],
  "search.public": [slow(10)],
  "search.me": [slow(10)],
  "me.stats": [down],
  "me.ratingHistory": [down],
  "me.milestones": [down],
  "me.profile.get": [down],
  "me.profile.overview": [down],
  "me.profile.update": [fail("validation_failed", { fields: { bio: "Use at most 160 characters." } })],
  "me.username.update": [conflict("username_taken"), fail("forbidden", { reason: "cooldown", details: { nextChangeAt: isoAt(days(12)) }, message: "You can change your username again in 12 days." })],
  "usernames.availability": [slow(10)],
  "me.avatar.uploadUrl": [fail("not_configured"), fail("payload_too_large")],
  "me.preferences.update": [down],
  "me.onboarding": [conflict("plan_required")],
  "me.blocks.list": [down],
  "me.blocks.create": [lost],
  "me.blocks.delete": [down],
  "me.push.list": [down],
  "me.push.delete": [lost],
  "me.push.test": [fail("conflict", { message: "This device is no longer registered." })],
  "me.pushDevices.create": [down],
  "me.export.create": [slow(3600)],
  "me.export.get": [down],
  "me.export.download": [fail("gone", { reason: "expired", message: "This archive has expired." })],
  "me.deletionPreview": [down],
  "me.delete": [fail("reverification_required"), conflict("in_game", { gameRef: live }), conflict("hosting_tournament")],
  "accounts.list": [down],
  "accounts.preview": [fail("upstream_unavailable")],
  "accounts.chesscom.lookup": [fail("upstream_unavailable"), slow(30)],
  "accounts.chesscom.link": [conflict("linked_elsewhere"), conflict("already_linked"), conflict("profile_closed")],
  "accounts.lichess.exchange": [conflict("linked_elsewhere"), fail("upstream_unavailable")],
  "accounts.sync": [conflict("sync_running"), slow(272)],
  "accounts.update": [lost],
  "accounts.unlink": [lost],
  "import.status": [down],
  "import.retry": [conflict("not_failed")],
  "billing.membership": [down],
  "billing.details": [fail("upstream_unavailable")],
  "billing.refresh": [fail("upstream_unavailable")],
  "billing.activation": [down],
  "billing.invoice": [lost],
  "billing.iap.apple": [conflict("purchase_in_use"), conflict("purchase_unbound"), conflict("purchase_stale"), fail("upstream_unavailable")],
  "billing.iap.google": [conflict("purchase_in_use"), conflict("purchase_unbound"), fail("upstream_unavailable")],
  "subscription.cancel": [conflict("already_cancelling")],
  "subscription.resume": [conflict("nothing_to_resume")],
  "subscription.pause": [conflict("paused_recently")],
  "subscription.changePlan": [conflict("payment_declined"), conflict("same_plan")],
  "subscription.changePlan.cancel": [conflict("no_scheduled_change")],
  "subscription.changePlan.preview": [conflict("renewal_unconfirmed")],
  "reports.create": [slow(120)],
  "contact.create": [fail("validation_failed", { fields: { message: "Write at least 10 characters." } }), slow(600)],
  "help.content": [down],
  "legal.content": [down],
  "consent.put": [down],
};

/** Every endpoint the apps call and that may fail. */
const failing = (keep: ReadonlySet<string> = KEPT): EndpointId[] => ENDPOINTS.map((e) => e.id as EndpointId).filter((id) => CLIENT_IDS.has(id) && !keep.has(id));

export function errors(): Scenario {
  const s = new Scenario("errors", "Every screen gets the error it can really get; asking again gives the next one", "member-default");
  for (const id of failing()) {
    const [first, ...then] = FAILURES[id] ?? [down];
    const { code, ...o } = must(first);
    s.error(id, code, { ...o, ...(then.length ? { then } : {}) });
  }
  return s;
}

const everything = (name: string, title: string, code: ErrorCode, o: Omit<Failure, "code"> = {}): Scenario =>
  new Scenario(name, title, "member-default").failAll(failing(), code, code, o);

function membershipEnds(): Scenario {
  const s = new Scenario("errors-402", "Members' screens answer 402 while the app still thinks you are a member; asking again gives the next reason", "member-default");
  denyMember(s, ...SUBSCRIPTION_REASONS);
  return s;
}

export const errorsByStatus = (): Scenario[] => [
  new Scenario("errors-401", "The session ends while the app is open: everything that needs an account answers 401", "member-default").failAll(
    ENDPOINTS.filter((e) => e.auth === "user" || e.auth === "member" || e.auth === "owner").map((e) => e.id as EndpointId).filter((id) => CLIENT_IDS.has(id)),
    "unauthorized",
    "unauthorized",
  ),
  membershipEnds(),
  everything("errors-403", "Everything answers 403", "forbidden"),
  everything("errors-404", "Everything answers 404 in the envelope", "not_found"),
  everything("errors-409", "Everything answers 409", "conflict"),
  everything("errors-422", "Everything answers 422", "illegal_moves"),
  everything("errors-429", "Everything answers 429 with 30 seconds to wait", "rate_limited", { retryAfterSec: 30 }),
  everything("errors-500", "Everything answers 500", "internal"),
  everything("errors-502", "Everything answers 502", "upstream_unavailable"),
  new Scenario("errors-html", "Everything answers a web page with status 404 instead of JSON", "member-default").same(failing(), "html", {
    status: 404,
    headers: { "content-type": "text/html; charset=utf-8" },
    body: "<!DOCTYPE html><html lang=\"en\"><head><title>404: This page could not be found.</title></head><body><h1>404</h1><p>This page could not be found.</p></body></html>",
  }),
];

export function maintenance(): Scenario {
  const s = new Scenario("maintenance", "Maintenance is running until 19:00: every call answers 503", "member-default");
  const notice = Misc.notice("active");
  const kept = new Set(["system.notice", "health.get"]);
  s.failAll(failing(kept), "maintenance", "maintenance", { details: { retryAt: notice.endsAt, notice }, retryAfterSec: 1800 });
  s.ok("system.notice", { notice, clients: Misc.clients() });
  return s;
}

export function maintenanceSoon(): Scenario {
  const s = new Scenario("maintenance-soon", "A notice about maintenance tonight; everything still works", "member-default");
  s.ok("system.notice", { notice: Misc.notice("scheduled"), clients: Misc.clients() });
  return s;
}

/** The server's VERSION_EXEMPT_IDS (apps/web/lib/api/client-version-gate.ts). */
const VERSION_EXEMPT = new Set(["system.notice", "health.get", "healthcheck.get", "contact.create", "feedback.create", "push.clicked", "me.pushDevices.delete"]);

export function updateRequired(): Scenario {
  const s = new Scenario("update-required", "This version of the app is too old: every call answers 426", "member-default");
  s.failAll(failing(VERSION_EXEMPT), "client_upgrade_required", "client_upgrade_required", { details: { minVersion: "9.0.0", storeUrl: Misc.STORE.ios } });
  s.ok("system.notice", { notice: null, clients: Misc.clients("9.0.0", "9.0.0", "9.1.0") });
  return s;
}

export function updateAvailable(): Scenario {
  const s = new Scenario("update-available", "A newer version is in the store; this one still works", "member-default");
  s.ok("system.notice", { notice: null, clients: Misc.clients("1.0.0", "1.0.0", "9.1.0") });
  return s;
}
