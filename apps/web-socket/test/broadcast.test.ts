// The ops broadcast's `notice` arm and the maintenance guard (phase-11 plan §7.5, §12.2 "Socket broadcast"; WP-F). No
// database: the HTTP surface and the socket rooms are the same for every persistence adapter.
//   unsigned / bad signature → 401, the `web` kid → 403; a `notice` reaches a user-room-only (`ent` expired) socket
//   and a spectator; `restart` (P2) unchanged; during an `online` window a new tournament-lobby pairing acks
//   `maintenance` while a running game's move is accepted; `null` clears; the boot restore from a stubbed
//   GET /api/system/notice (good, none, invalid, down); the CLI's `notice` sub-command builds and validates the body.
import { after, afterEach, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { parseKeyRing, signInternal } from "@repo/contracts/internal/auth";
import type { SystemNoticeV1 } from "@repo/contracts/http/system";
import { ROOM } from "@repo/contracts/socket/rooms";
import { createSocketServer, type SocketServerHandle } from "../src/app";
import { requestFor } from "../src/cli/internal";
import { staticLoopLag } from "../src/obs/metrics";
import { SILENT_LOGGER, createMemoryMetrics } from "../src/ports";
import { applyNotice, currentNotice, maintenanceAckFor, maintenanceGuard, restoreNotice } from "../src/system/notice";
import { MemoryPersistence, closeAllClients, connect, delay, move, startGame, testEnv, testTiming, user, waitFor, type TestServer } from "./helpers";

const k = () => randomBytes(32).toString("base64");
const RING = `web:${k()},ops:${k()},wk:${k()}`;
const keys = parseKeyRing(RING);

function signed(path: string, body: unknown, kid = "ops") {
  const raw = JSON.stringify(body);
  const headers = signInternal({ keys, method: "POST", path, body: raw, nowMs: Date.now(), kid });
  return { raw, headers: { ...headers, "content-type": "application/json" } };
}

function notice(patch: Partial<SystemNoticeV1> = {}): SystemNoticeV1 {
  const now = Date.now();
  return {
    v: 1,
    id: "2026-11-20-db-move",
    mode: "active",
    startsAt: new Date(now - 60_000).toISOString(),
    endsAt: new Date(now + 30 * 60_000).toISOString(),
    message: "We’re moving games to faster servers.",
    affects: ["online"],
    ...patch,
  };
}

describe("POST /internal/broadcast · notice (P11)", () => {
  let handle: SocketServerHandle;
  let url: string;
  const persistence = new MemoryPersistence();

  before(async () => {
    handle = createSocketServer({
      env: testEnv({ INTERNAL_API_SECRET: RING }),
      persistence,
      log: SILENT_LOGGER,
      metrics: createMemoryMetrics(),
      timing: testTiming(),
      loopLag: staticLoopLag(1),
      drainTimeoutMs: 1_000,
    });
    url = `http://127.0.0.1:${await handle.listen(0, "127.0.0.1")}`;
  });
  afterEach(() => {
    closeAllClients();
    // Directly, not over HTTP: an identical signed body within the same second is (rightly) refused as a replay.
    applyNotice(handle.io, null);
  });
  after(() => handle.shutdown());

  const post = (raw: string, headers: Record<string, string>) => fetch(`${url}/internal/broadcast`, { method: "POST", headers, body: raw });

  test("missing or wrong signature → 401; the web kid → 403; a malformed notice → 400; nothing is kept", async () => {
    const body = { v: 1, type: "notice", notice: notice() };
    assert.equal((await post(JSON.stringify(body), { "content-type": "application/json" })).status, 401, "unsigned");
    const s = signed("/internal/broadcast", body);
    const tampered = { ...s.headers, "x-rc-sig": s.headers["x-rc-sig"].replace(/^./, (c) => (c === "A" ? "B" : "A")) };
    assert.equal((await post(s.raw, tampered)).status, 401, "bad signature");
    const web = signed("/internal/broadcast", body, "web");
    assert.equal((await post(web.raw, web.headers)).status, 403, "web may not broadcast");
    const bad = signed("/internal/broadcast", { v: 1, type: "notice", notice: { ...notice(), affects: [] } });
    assert.equal((await post(bad.raw, bad.headers)).status, 400, "affects must not be empty");
    assert.equal(currentNotice(handle.io), null);
  });

  test("a notice reaches every socket (a user-room-only socket with an expired entitlement, a player) → 202 { ok, sockets }", async () => {
    const server = { url, handle, persistence } as unknown as TestServer;
    const { W } = await startGame(server, user("w"), user("b"));
    const lapsed = await connect(url, user("lapsed"), { ent: Math.floor(Date.now() / 1000) - 60 });
    const n = notice({ affects: ["all"] });
    const gotW = waitFor<SystemNoticeV1 | null>(W, "system:notice");
    const gotLapsed = waitFor<SystemNoticeV1 | null>(lapsed.socket, "system:notice");
    const s = signed("/internal/broadcast", { v: 1, type: "notice", notice: n });
    const res = await post(s.raw, s.headers);
    assert.equal(res.status, 202);
    const out = (await res.json()) as { ok: boolean; sockets: number };
    assert.equal(out.ok, true);
    assert.ok(out.sockets >= 3, `sockets ${out.sockets}`);
    assert.deepEqual(await gotW, n);
    assert.deepEqual(await gotLapsed, n);
    assert.deepEqual(currentNotice(handle.io), n);

    const cleared = waitFor<SystemNoticeV1 | null>(lapsed.socket, "system:notice");
    const c = signed("/internal/broadcast", { v: 1, type: "notice", notice: null });
    assert.equal((await post(c.raw, c.headers)).status, 202);
    assert.equal(await cleared, null);
    assert.equal(currentNotice(handle.io), null);
  });

  test("during an online window a new lobby pairing acks `maintenance` while a running game's move is accepted", async () => {
    const server = { url, handle, persistence } as unknown as TestServer;
    const { game, W } = await startGame(server, user("w2"), user("b2"));
    const lobby = await connect(url, user("lobby"));
    const s = signed("/internal/broadcast", { v: 1, type: "notice", notice: notice({ affects: ["online"] }) });
    assert.equal((await post(s.raw, s.headers)).status, 202);

    const ack = (await lobby.socket.timeout(2_000).emitWithAck("join_tournament_lobby", { tournamentReferenceId: "t-maint-1" })) as {
      ok: boolean;
      code: string;
      retryAfterMs: number;
    };
    assert.equal(ack.ok, false);
    assert.equal(ack.code, "maintenance");
    assert.ok(ack.retryAfterMs >= 60_000 && ack.retryAfterMs <= 30 * 60_000 + 1_000, `retryAfterMs ${ack.retryAfterMs}`);
    assert.equal(handle.io.sockets.adapter.rooms.has(ROOM.tournament("t-maint-1")), false, "the lobby was not joined");

    const moved = (await move(W, game.ref, 0, "e2e4")) as { ok: boolean };
    assert.equal(moved.ok, true, "the running game continues");

    // An area that is not `online` leaves pairing alone; so does a cleared notice.
    const coach = signed("/internal/broadcast", { v: 1, type: "notice", notice: notice({ affects: ["coach"] }) });
    assert.equal((await post(coach.raw, coach.headers)).status, 202);
    assert.equal(maintenanceGuard(handle.io), null);
    lobby.socket.emit("join_tournament_lobby", { tournamentReferenceId: "t-maint-2" });
    await delay(100);
    assert.equal(handle.io.sockets.adapter.rooms.has(ROOM.tournament("t-maint-2")), true);
  });

  test("restart (P2) is unchanged next to the notice arm", async () => {
    const s = signed("/internal/broadcast", { v: 1, type: "restart", inSeconds: 30 });
    const res = await post(s.raw, s.headers);
    assert.equal(res.status, 202);
    const out = (await res.json()) as { restartAt: number; rooms: number };
    assert.equal(typeof out.restartAt, "number");
    const strict = signed("/internal/broadcast", { v: 1, type: "restart", inSeconds: 30, extra: true });
    assert.equal((await post(strict.raw, strict.headers)).status, 400, "the restart arm stays strict");
  });
});

describe("maintenance ack rules", () => {
  test("active + all|online refuses; scheduled, resolved, coach-only and none pass; retryAfterMs ≥ 60 s", () => {
    const now = Date.parse("2026-11-20T13:50:00Z");
    const base = notice({ startsAt: "2026-11-20T13:30:00Z", endsAt: "2026-11-20T14:00:00Z" });
    assert.deepEqual(maintenanceAckFor(base, now), { ok: false, code: "maintenance", message: "Online play is paused for maintenance.", retryAfterMs: 600_000 });
    assert.equal(maintenanceAckFor({ ...base, affects: ["all"] }, now)?.code, "maintenance");
    assert.equal(maintenanceAckFor({ ...base, mode: "scheduled" }, now), null);
    assert.equal(maintenanceAckFor({ ...base, mode: "resolved" }, now), null);
    assert.equal(maintenanceAckFor({ ...base, affects: ["coach", "import"] }, now), null);
    assert.equal(maintenanceAckFor(null, now), null);
    assert.equal(maintenanceAckFor(base, Date.parse("2026-11-20T14:30:00Z"))?.retryAfterMs, 60_000, "past endsAt: one minute");
  });
});

describe("boot restore from GET /api/system/notice", () => {
  let web: HttpServer;
  let webUrl: string;
  let answer: { status: number; body: unknown } = { status: 200, body: { data: { notice: null } } };
  const paths: string[] = [];

  before(async () => {
    web = createServer((req, res) => {
      paths.push(req.url ?? "");
      res.writeHead(answer.status, { "content-type": "application/json" });
      res.end(JSON.stringify(answer.body));
    });
    await new Promise<void>((resolve) => web.listen(0, "127.0.0.1", resolve));
    webUrl = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;
  });
  after(() => new Promise<void>((resolve) => web.close(() => resolve())));

  test("a restored online notice keeps refusing pairings after a restart; none, invalid and down leave null", async () => {
    const io = {};
    const n = notice({ affects: ["online"] });
    answer = { status: 200, body: { data: { notice: n } } };
    assert.deepEqual(await restoreNotice(io, { webAppUrl: `${webUrl}/`, log: SILENT_LOGGER }), n);
    assert.equal(paths.at(-1), "/api/system/notice");
    assert.equal(maintenanceGuard(io)?.code, "maintenance");

    answer = { status: 200, body: { data: { notice: null } } };
    assert.equal(await restoreNotice(io, { webAppUrl: webUrl, log: SILENT_LOGGER }), null);
    assert.equal(maintenanceGuard(io), null);

    const other = {};
    answer = { status: 200, body: { data: { notice: { ...n, mode: "later" } } } };
    assert.equal(await restoreNotice(other, { webAppUrl: webUrl, log: SILENT_LOGGER }), null);
    answer = { status: 503, body: { error: { code: "maintenance" } } };
    assert.equal(await restoreNotice(other, { webAppUrl: webUrl, log: SILENT_LOGGER }), null);
    assert.equal(await restoreNotice(other, { webAppUrl: null, log: SILENT_LOGGER }), null);
    assert.equal(await restoreNotice(other, { webAppUrl: "http://127.0.0.1:9", log: SILENT_LOGGER, timeoutMs: 500 }), null);
    assert.equal(currentNotice(other), null);
  });

  test("a broadcast that lands while the restore's read is in flight wins over the read's (older, cached) answer", async () => {
    const io = { emit: () => true };
    const live = notice({ id: "m-live", affects: ["online"] });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    // The web app's cached answer says "no notice" and arrives only after the broadcast.
    const fetchImpl = (async () => {
      await held;
      return new Response(JSON.stringify({ data: { notice: null } }), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const restoring = restoreNotice(io, { webAppUrl: webUrl, log: SILENT_LOGGER, fetchImpl });
    applyNotice(io, live);
    release();
    assert.equal(await restoring, null, "what the read said");
    assert.deepEqual(currentNotice(io), live, "the broadcast's notice is kept");
    assert.equal(maintenanceGuard(io)?.code, "maintenance", "pairing stays refused");

    // With no broadcast in between the read's answer is applied as before.
    const quiet = {};
    const stale = notice({ id: "m-old", affects: ["online"] });
    answer = { status: 200, body: { data: { notice: stale } } };
    assert.deepEqual(await restoreNotice(quiet, { webAppUrl: webUrl, log: SILENT_LOGGER }), stale);
    assert.deepEqual(currentNotice(quiet), stale);
  });
});

describe("signing CLI · notice", () => {
  test("--stdin / --json / --clear build the signed body; invalid JSON or notice refused without echoing it", () => {
    const n = notice();
    const fromStdin = requestFor(["notice", "--stdin"], JSON.stringify(n));
    assert.deepEqual(fromStdin, { method: "POST", path: "/internal/broadcast", body: JSON.stringify({ v: 1, type: "notice", notice: n }), kid: "ops" });
    assert.deepEqual(requestFor(["notice", "--json", JSON.stringify(n)]), fromStdin);
    assert.equal((requestFor(["notice", "--clear"]) as { body: string }).body, JSON.stringify({ v: 1, type: "notice", notice: null }));
    const notJson = requestFor(["notice", "--json", "{oops secret"]) as { error: string };
    assert.equal(notJson.error, "the notice is not valid JSON");
    const invalid = requestFor(["notice", "--stdin"], JSON.stringify({ ...n, affects: [] })) as { error: string };
    assert.match(invalid.error, /not a valid SystemNoticeV1 \(affects\)/);
    assert.ok("error" in requestFor(["notice"]));
    assert.ok("error" in requestFor(["notice", "--stdin"], "  "));
  });
});
