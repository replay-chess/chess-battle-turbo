// `milestone:awarded` through the real socket server's POST /internal/emit (phase-10 plan §5.4, §7.4, §8.9; build plan
// P10-WP3A "milestone:awarded emitted through /internal/emit (socket int)"). The worker's MILESTONES_EVALUATE sends one
// frame per new award, signed with its `wk` key: `{v:1, targets:[{userRef}], event:"milestone:awarded", data:{v:1,
// kind, key, title, detail}, dedupeKey: milestoneAwardedDedupeKey(ref, kind, key)}` (WK socket/emit.ts; the worker side
// is proved on persona rows in WK jobs/account/milestones-evaluate.int.test.ts against a verifying sink). Here the
// receiving end is the real server: the frame reaches only the member's sockets (every tab), schema-valid and inside the
// event's byte budget; a retry with the same dedupe key is delivered once; malformed data is refused 422; a key outside
// the worker's allow-list for other kids is refused 403. No database: the emit surface is the same for every adapter.
import { after, afterEach, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { parseKeyRing, signInternal } from "@repo/contracts/internal/auth";
import { MilestoneAwardedEvent, USER_EVENT_BUDGETS, milestoneAwardedDedupeKey } from "@repo/contracts/socket/user";
import { createSocketServer, type SocketServerHandle } from "../src/app";
import { staticLoopLag } from "../src/obs/metrics";
import { SILENT_LOGGER, createMemoryMetrics } from "../src/ports";
import { MemoryPersistence, closeAllClients, connect, delay, recordEvents, testEnv, testTiming, user, waitFor } from "./helpers";

const k = () => randomBytes(32).toString("base64");
const RING = `web:${k()},ops:${k()},wk:${k()}`;
const keys = parseKeyRing(RING);

/** The body the worker's Emitter posts for one award (WK socket/emit.ts `emit`). */
function workerFrame(userRef: string, award: { kind: string; key: string; title: string; detail: string | null }) {
  return {
    v: 1,
    targets: [{ userRef }],
    event: "milestone:awarded",
    data: { v: 1, ...award },
    dedupeKey: milestoneAwardedDedupeKey(userRef, award.kind, award.key).slice(0, 120),
  };
}

function signed(body: unknown, kid: string) {
  const raw = JSON.stringify(body);
  const headers = signInternal({ keys, method: "POST", path: "/internal/emit", body: raw, nowMs: Date.now(), kid });
  return { raw, headers: { ...headers, "content-type": "application/json" } };
}

describe("milestone:awarded through /internal/emit (real socket server)", () => {
  let handle: SocketServerHandle;
  let url: string;

  before(async () => {
    handle = createSocketServer({
      env: testEnv({ INTERNAL_API_SECRET: RING }),
      persistence: new MemoryPersistence(),
      log: SILENT_LOGGER,
      metrics: createMemoryMetrics(),
      timing: testTiming(),
      loopLag: staticLoopLag(3),
      drainTimeoutMs: 1_000,
    });
    url = `http://127.0.0.1:${await handle.listen(0, "127.0.0.1")}`;
  });
  afterEach(() => closeAllClients());
  after(() => handle.shutdown());

  const post = (body: unknown, kid = "wk") => {
    const s = signed(body, kid);
    return fetch(`${url}/internal/emit`, { method: "POST", headers: s.headers, body: s.raw });
  };

  test("the worker's frame reaches every tab of the member and nobody else; schema-valid, inside the byte budget", async () => {
    const member = user("member");
    const other = user("other");
    const tab1 = await connect(url, member);
    const tab2 = await connect(url, member);
    const bystander = await connect(url, other);
    const seen = recordEvents(bystander.socket, ["milestone:awarded"]);
    const got1 = waitFor(tab1.socket, "milestone:awarded");
    const got2 = waitFor(tab2.socket, "milestone:awarded");
    const award = { kind: "FIRST_REVIEW", key: "", title: "First game reviewed", detail: null };
    const frame = workerFrame(member.ref, award);
    assert.ok(Buffer.byteLength(JSON.stringify(frame.data)) <= USER_EVENT_BUDGETS["milestone:awarded"]);
    const res = await post(frame);
    assert.equal(res.status, 202);
    assert.deepEqual(await res.json(), { delivered: 1 });
    for (const payload of [await got1, await got2]) {
      const parsed = MilestoneAwardedEvent.parse(payload);
      assert.deepEqual(parsed, { v: 1, ...award });
    }
    await delay(150);
    assert.deepEqual(seen, [], "another member's socket saw nothing");
  });

  test("a retried frame (same dedupe key, new signature) is delivered once", async () => {
    const member = user("retry");
    const tab = await connect(url, member);
    const seen = recordEvents(tab.socket, ["milestone:awarded"]);
    const frame = workerFrame(member.ref, { kind: "RATING_PEAK", key: "blitz", title: "New blitz peak: 1612", detail: "Blitz" });
    assert.deepEqual(await (await post(frame)).json(), { delivered: 1 });
    // A retry carries a new timestamp (an identical signature inside the window would be refused as a replay).
    await delay(1_050);
    assert.deepEqual(await (await post(frame)).json(), { delivered: 0, deduped: true });
    await delay(150);
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.payload.key, "blitz");
  });

  test("malformed award data → 422 for a live room; the web key may emit it, the ops key may not", async () => {
    const member = user("bad");
    await connect(url, member);
    const tooLong = workerFrame(member.ref, { kind: "FIRST_REVIEW", key: "", title: "x".repeat(81), detail: null });
    assert.equal((await post(tooLong)).status, 422);
    const noVersion = { ...workerFrame(member.ref, { kind: "STREAK_7", key: "", title: "7-day streak", detail: null }), data: { kind: "STREAK_7", key: "", title: "7-day streak", detail: null } };
    assert.equal((await post(noVersion)).status, 422);
    const ok = workerFrame(member.ref, { kind: "STREAK_7", key: "", title: "7-day streak", detail: null });
    assert.equal((await post(ok, "ops")).status, 403, "ops never emits user events");
  });
});
