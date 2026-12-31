// P11's additions to the socket protocol (phase-11 plan §7.2, §7.5; D10, D17): `system:notice` registered as a
// server event for every socket (never an `/internal/emit` event), its size budget at every field's maximum, the
// broadcast body as a discriminated union that keeps P2's strict `restart` arm, and the `maintenance` ack code.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isSocketErrorCode, SOCKET_ERROR_CODES } from "../codes";
import { BroadcastBody, NoticeBroadcastBody, NoticeBroadcastResponse, RestartBroadcastBody } from "../internal";
import { EMIT_EVENTS, emitEventFor, isServerEventName, SERVER_EVENTS, SYSTEM_EVENT_SPECS } from "../registry";
import { SYSTEM_EVENT_BUDGETS, SystemNoticeEvent } from "../system";

const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v), "utf8");

const NOTICE = {
  v: 1,
  id: "2026-11-20-db-move",
  mode: "active",
  startsAt: "2026-11-20T13:00:00.000Z",
  endsAt: "2026-11-20T14:00:00.000Z",
  message: "We're moving games to faster servers.",
  affects: ["online"],
} as const;

/** Every field at its maximum (the worst case the budget must hold). */
const WORST = {
  v: 1,
  id: "x".repeat(40),
  mode: "scheduled",
  startsAt: "2026-11-20T18:30:00.000+05:30",
  endsAt: "2026-11-20T19:30:00.000+05:30",
  message: "m".repeat(200),
  affects: ["all", "online", "coach", "import"],
  statusUrl: `https://status.example.com/${"p".repeat(173)}`,
} as const;

describe("system:notice (P11)", () => {
  it("is a server event for every socket, without seq, and is not injectable through /internal/emit", () => {
    assert.ok(isServerEventName("system:notice"));
    const spec = SERVER_EVENTS["system:notice"];
    assert.equal(spec, SYSTEM_EVENT_SPECS["system:notice"]);
    assert.deepEqual([...spec.to], ["all-sockets"]);
    assert.equal(spec.seq, false);
    assert.equal("system:notice" in EMIT_EVENTS, false);
    assert.deepEqual(emitEventFor("system:notice", "dev"), { ok: false, reason: "unknown" });
  });

  it("carries a notice or null (cleared)", () => {
    assert.ok(SystemNoticeEvent.safeParse(NOTICE).success);
    assert.ok(SystemNoticeEvent.safeParse(null).success);
    assert.equal(SystemNoticeEvent.safeParse({ ...NOTICE, affects: [] }).success, false);
    assert.equal(SystemNoticeEvent.safeParse(undefined).success, false);
  });

  it(`stays within ${SYSTEM_EVENT_BUDGETS["system:notice"]} B with every field at its maximum`, () => {
    assert.ok(SystemNoticeEvent.safeParse(WORST).success, "the worst case is a valid notice");
    assert.equal(WORST.statusUrl.length, 200);
    const size = bytes(WORST);
    assert.ok(size <= SERVER_EVENTS["system:notice"].budget, `system:notice is ${size} B`);
    assert.ok(bytes(NOTICE) <= 260, "the board's notice is small");
  });
});

describe("BroadcastBody (P2 restart + P11 notice)", () => {
  it("keeps P2's restart arm exactly: strict, 5..600 s", () => {
    assert.ok(BroadcastBody.safeParse({ v: 1, type: "restart", inSeconds: 30 }).success);
    assert.equal(BroadcastBody.safeParse({ v: 1, type: "restart", inSeconds: 4 }).success, false);
    assert.equal(BroadcastBody.safeParse({ v: 1, type: "restart", inSeconds: 601 }).success, false);
    assert.equal(BroadcastBody.safeParse({ v: 1, type: "restart", inSeconds: 30, notice: null }).success, false, "strict");
    assert.equal(RestartBroadcastBody.safeParse({ v: 1, type: "restart", inSeconds: 30 }).success, true);
  });

  it("adds the notice arm: a notice or null, strict, v1 only", () => {
    const set = BroadcastBody.parse({ v: 1, type: "notice", notice: NOTICE });
    assert.equal(set.type, "notice");
    assert.ok(set.type === "notice" && set.notice?.id === NOTICE.id);
    assert.ok(BroadcastBody.safeParse({ v: 1, type: "notice", notice: null }).success);
    assert.equal(BroadcastBody.safeParse({ v: 1, type: "notice" }).success, false, "notice is required (null clears)");
    assert.equal(BroadcastBody.safeParse({ v: 1, type: "notice", notice: null, inSeconds: 30 }).success, false, "strict");
    assert.equal(BroadcastBody.safeParse({ v: 2, type: "notice", notice: null }).success, false);
    assert.equal(BroadcastBody.safeParse({ v: 1, type: "notice", notice: { ...NOTICE, mode: "paused" } }).success, false);
    assert.equal(BroadcastBody.safeParse({ v: 1, type: "shutdown" }).success, false);
    assert.ok(NoticeBroadcastBody.safeParse({ v: 1, type: "notice", notice: null }).success);
    assert.ok(NoticeBroadcastResponse.safeParse({ ok: true, sockets: 0 }).success);
  });
});

describe("socket ack codes", () => {
  it("adds maintenance (append-only)", () => {
    assert.ok(isSocketErrorCode("maintenance"));
    // P10 appended `watch_limit` after it.
    assert.equal(SOCKET_ERROR_CODES.indexOf("maintenance"), 20);
    // P9's two codes (already_in_game, invalid) sit between P2's last code and this one.
    assert.equal(SOCKET_ERROR_CODES.indexOf("internal"), 17, "P2's codes keep their order");
    assert.deepEqual(SOCKET_ERROR_CODES.slice(18, 21), ["already_in_game", "invalid", "maintenance"]);
  });
});
