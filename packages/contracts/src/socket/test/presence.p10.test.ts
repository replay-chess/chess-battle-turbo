// P10 socket contracts (phase-10 plan §5.4, §7.4, §8.8; D8): the presence commands are entries of the one command
// table (so the socket server's registerCommands() accepts them once WS registers handlers), presence:state is a
// watcher-only server event with a measured budget, the user-room events P10 adds are emittable by the right kid only,
// and entitlement:changed gained an optional `cause` without breaking P4's payloads.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { kidMayEmit } from "../../internal/auth";
import { KICK_REASONS, KickBodyV1 } from "../../internal/kick";
import { AccountPurgeBody, AccountPurgeParams, CustomerSyncBody, PauseEdgeBody, WEB_PURGE_STEPS } from "../../internal/account";
import { ENTITLEMENT_CAUSES } from "../../http/billing.plain";
import { COMMANDS, COMMAND_NAMES, isCommandName, parseCommand } from "../commands";
import { SOCKET_ERROR_CODES } from "../codes";
import { eventBudget } from "../limits";
import {
  PRESENCE_STATE_BUDGET,
  PRESENCE_TICKET_MAX_CHARS,
  PRESENCE_WATCH_ACK_BUDGET,
  PRESENCE_WATCH_MAX_TARGETS,
  PRESENCE_WATCH_RATE,
  PresenceState,
  PresenceTicketClaims,
  PresenceWatchOk,
} from "../presence";
import { EMIT_EVENTS, SERVER_EVENTS, emitEventFor } from "../registry";
import { EntitlementChangedEvent, USER_EVENTS } from "../user";
import { userEventFixtures } from "../fixtures/user";

const USER = "cm1a7rt0q0002ls8d9x0k4vze";
const GAME = "cm3k9x2p10007slzpqa8hd4fe";
const TICKET = "eyJ0eXAiOiJwcmVzZW5jZSJ9.c2lnbmF0dXJlLW9mLXRoZS10aWNrZXQ";

const worstState = () => ({ userRef: USER, online: true, activity: { kind: "game" as const, gameRef: GAME, label: "C".repeat(32), spectatable: true } });

describe("presence commands (§7.4)", () => {
  it("presence:watch and presence:unwatch are registered commands with their limits", () => {
    assert.ok(isCommandName("presence:watch") && isCommandName("presence:unwatch"));
    assert.ok(COMMAND_NAMES.includes("presence:watch"));
    assert.deepEqual(COMMANDS["presence:watch"].rate, { limit: 5, windowMs: 10_000 });
    assert.equal(COMMANDS["presence:watch"].rate, PRESENCE_WATCH_RATE);
    assert.equal(COMMANDS["presence:unwatch"].rate, null);
    assert.deepEqual([...COMMANDS["presence:watch"].errors], ["not_member", "watch_limit"]);
    assert.ok(SOCKET_ERROR_CODES.includes("watch_limit"));
  });

  it("parses a watch of ≤ 20 targets with tickets; refuses 0, 21, a bad ref or an oversize ticket", () => {
    const one = { targets: [{ userRef: USER, ticket: TICKET }] };
    assert.equal(parseCommand("presence:watch", one).success, true);
    assert.equal(parseCommand("presence:watch", { targets: [] }).success, false);
    assert.equal(parseCommand("presence:watch", { targets: Array(PRESENCE_WATCH_MAX_TARGETS + 1).fill(one.targets[0]) }).success, false);
    assert.equal(parseCommand("presence:watch", { targets: [{ userRef: "nope", ticket: TICKET }] }).success, false);
    assert.equal(parseCommand("presence:watch", { targets: [{ userRef: USER, ticket: "x".repeat(PRESENCE_TICKET_MAX_CHARS + 1) }] }).success, false);
    assert.equal(parseCommand("presence:unwatch", { userRefs: [USER] }).success, true);
    assert.equal(parseCommand("presence:unwatch", { userRefs: [] }).success, false);
    // A negative ack (not_member for a user-room-only socket) and the ok ack both parse.
    assert.equal(COMMANDS["presence:watch"].ack.safeParse({ ok: false, code: "not_member" }).success, true);
    assert.equal(COMMANDS["presence:watch"].ack.safeParse({ ok: true, states: [] }).success, true);
  });

  it("ticket claims: typ presence, watcher and target refs, an expiry", () => {
    assert.equal(PresenceTicketClaims.safeParse({ typ: "presence", w: USER, t: GAME, exp: 1_800_000_000 }).success, true);
    assert.equal(PresenceTicketClaims.safeParse({ typ: "socket", w: USER, t: GAME, exp: 1 }).success, false);
  });

  it("budgets are measured: presence:state worst case and a 20-target ack", () => {
    const state = worstState();
    assert.equal(PresenceState.safeParse(state).success, true);
    const size = Buffer.byteLength(JSON.stringify(state));
    assert.ok(size <= PRESENCE_STATE_BUDGET && size >= PRESENCE_STATE_BUDGET * 0.7, `${size} B vs ${PRESENCE_STATE_BUDGET} B`);
    assert.equal(eventBudget("presence:state"), PRESENCE_STATE_BUDGET);
    const ack = { ok: true, states: Array(PRESENCE_WATCH_MAX_TARGETS).fill(state) };
    assert.equal(PresenceWatchOk.safeParse(ack).success, true);
    const ackSize = Buffer.byteLength(JSON.stringify(ack));
    assert.ok(ackSize <= PRESENCE_WATCH_ACK_BUDGET && ackSize >= PRESENCE_WATCH_ACK_BUDGET * 0.9, `${ackSize} B`);
  });

  it("presence:state goes to watchers only, from the socket server (never through /internal/emit)", () => {
    assert.deepEqual([...SERVER_EVENTS["presence:state"].to], ["watchers"]);
    assert.equal(SERVER_EVENTS["presence:state"].seq, false);
    assert.equal("presence:state" in EMIT_EVENTS, false);
    assert.deepEqual(emitEventFor("presence:state", "dev"), { ok: false, reason: "unknown" });
  });
});

describe("P10 user-room events (§5.4)", () => {
  it("the web emits profile and block changes; the worker emits export and milestone events only", () => {
    for (const name of ["profile:updated", "blocks:changed", "export:ready", "milestone:awarded"]) {
      assert.ok(name in USER_EVENTS, name);
      assert.equal(kidMayEmit("web", name), true, `web → ${name}`);
      assert.deepEqual([...EMIT_EVENTS[name as keyof typeof EMIT_EVENTS].to], ["user"], name);
    }
    assert.equal(kidMayEmit("wk", "export:ready"), true);
    assert.equal(kidMayEmit("wk", "milestone:awarded"), true);
    assert.equal(kidMayEmit("wk", "profile:updated"), false, "a worker never fakes a profile change");
    assert.equal(kidMayEmit("wk", "blocks:changed"), false);
    assert.equal(kidMayEmit("wk", "entitlement:changed"), false, "nor a membership");
  });

  it("blocks:changed names a username, never a ref; profile:updated lists only known fields", () => {
    const fx = userEventFixtures();
    assert.equal(USER_EVENTS["blocks:changed"].safeParse({ ...fx["blocks:changed"], username: "_x" }).success, false);
    assert.equal(USER_EVENTS["profile:updated"].safeParse({ v: 1, fields: ["email"] }).success, false);
    assert.equal(USER_EVENTS["profile:updated"].safeParse({ v: 1, fields: [] }).success, false);
  });

  it("entitlement:changed: P4's payload still parses; `cause` is one of the six", () => {
    const fx = userEventFixtures()["entitlement:changed"];
    assert.equal(EntitlementChangedEvent.safeParse(fx).success, true, "no cause (P4's emitters)");
    for (const cause of ENTITLEMENT_CAUSES) assert.equal(EntitlementChangedEvent.safeParse({ ...fx, cause }).success, true, cause);
    assert.equal(EntitlementChangedEvent.safeParse({ ...fx, cause: "refund" }).success, false);
    assert.deepEqual([...ENTITLEMENT_CAUSES], ["snapshot", "payment_failed", "payment_succeeded", "pause_start", "pause_end", "scheduled_change"]);
  });
});

describe("P10 internal contracts", () => {
  it("kick reasons notify, export, purge, milestones, pause_edge appended after P7's review_text", () => {
    const at = KICK_REASONS.indexOf("review_text");
    assert.deepEqual(KICK_REASONS.slice(at + 1), ["notify", "export", "purge", "milestones", "pause_edge"]);
    assert.equal(KickBodyV1.safeParse({ v: 1, reason: "notify", runAt: "2026-12-02T13:30:00.000Z", kinds: ["NOTIFY_REMINDERS"] }).success, true);
    assert.equal(KickBodyV1.safeParse({ v: 1, reason: "export", runAt: "2026-12-02T13:30:00.000Z" }).success, true);
  });

  it("INT-P1…P3 bodies are strict and versioned; the web runs the provider and Clerk steps only", () => {
    assert.deepEqual([...WEB_PURGE_STEPS], ["billing_cancel", "billing_customer_delete", "clerk_delete"]);
    assert.equal(AccountPurgeParams.safeParse({ deletionId: USER, step: "billing_cancel" }).success, true);
    assert.equal(AccountPurgeParams.safeParse({ deletionId: USER, step: "provider_cancel" }).success, false, "provider-neutral name only");
    assert.equal(AccountPurgeBody.safeParse({ v: 1 }).success, true);
    assert.equal(AccountPurgeBody.safeParse({ v: 1, x: 1 }).success, false);
    assert.equal(PauseEdgeBody.safeParse({ v: 1, userRef: USER, edge: "start" }).success, true);
    assert.equal(PauseEdgeBody.safeParse({ v: 1, userRef: USER, edge: "middle" }).success, false);
    assert.equal(CustomerSyncBody.safeParse({ v: 2, userRef: USER }).success, false);
  });
});
