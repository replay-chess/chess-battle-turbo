// The consent gate of server-side analytics (docs/native/BACKEND-COMPLIANCE.md C1): an account's reference leaves the
// server only when the account allows analytics; service events go out without it; a failed lookup counts as "no".
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  SERVICE_DISTINCT_ID,
  analyticsConsentLookup,
  analyticsConsentSql,
  createConsentQueue,
  gateServerEvents,
  isSystemDistinctId,
  type ServerEvent,
} from "./analytics";

const YES = "cmyesaccount0000000000001";
const NO = "cmnoaccount00000000000001";
const ev = (event: string, distinctId: string, properties: Record<string, unknown> = { n: 1 }): ServerEvent => ({ event, distinctId, properties });
const allowed = async (refs: readonly string[]) => new Set(refs.filter((r) => r === YES));
const isServiceEvent = (name: string) => name === "webhook_processed";

describe("gateServerEvents", () => {
  it("sends an account's event only when the account allows analytics", async () => {
    const out = await gateServerEvents([ev("game_started", YES), ev("game_started", NO)], { allowed, isServiceEvent });
    assert.deepEqual(out, [ev("game_started", YES)], "unchanged for the one, nothing for the other");
  });

  it("sends a service event without the account reference and without a person profile", async () => {
    const out = await gateServerEvents([ev("webhook_processed", NO), ev("webhook_processed", YES)], { allowed, isServiceEvent });
    assert.deepEqual(out, [
      { event: "webhook_processed", distinctId: SERVICE_DISTINCT_ID, properties: { n: 1, $process_person_profile: false } },
      ev("webhook_processed", YES),
    ]);
    assert.ok(!JSON.stringify(out[0]).includes(NO));
  });

  it("asks once per account, never for a system id, and not at all without accounts", async () => {
    const asked: (readonly string[])[] = [];
    const gate = { allowed: async (refs: readonly string[]) => (asked.push(refs), new Set<string>()) };
    const out = await gateServerEvents([ev("a", NO), ev("b", NO), ev("c", "system"), ev("d", "anonymous:server")], gate);
    assert.deepEqual(asked, [[NO]]);
    assert.deepEqual(out.map((e) => [e.event, e.distinctId, e.properties.$process_person_profile]), [
      ["c", "system", false],
      ["d", "anonymous:server", false],
    ]);
    await gateServerEvents([ev("c", "system:webhook:clerk")], gate);
    assert.equal(asked.length, 1);
  });

  it("a failed lookup is a no: account events are dropped, service events lose the reference", async () => {
    const errors: unknown[] = [];
    const gate = { allowed: async () => Promise.reject(new Error("db down")), isServiceEvent, onError: (e: unknown) => errors.push(e) };
    const out = await gateServerEvents([ev("game_started", YES), ev("webhook_processed", YES)], gate);
    assert.deepEqual(out.map((e) => [e.event, e.distinctId]), [["webhook_processed", SERVICE_DISTINCT_ID]]);
    assert.equal(errors.length, 1);
  });

  it("knows a system id from an account reference", () => {
    for (const id of ["system", "system:webhook:billing", "anonymous:server", SERVICE_DISTINCT_ID]) assert.equal(isSystemDistinctId(id), true, id);
    for (const id of [YES, "systematic", "", "user:system"]) assert.equal(isSystemDistinctId(id), false, id);
  });
});

describe("analyticsConsentLookup", () => {
  it("reads the stored choice of the asked accounts in one statement, and none for an empty list", async () => {
    const statements: { text: string; values: unknown[] }[] = [];
    const db = { $queryRaw: async (sql: { text: string; values: unknown[] }) => (statements.push(sql), [{ ref: YES }]) };
    const lookup = analyticsConsentLookup(db as never);
    assert.deepEqual(await lookup([YES, NO]), new Set([YES]));
    assert.deepEqual(await lookup([]), new Set());
    assert.equal(statements.length, 1);
    assert.deepEqual(statements[0]!.values, [[YES, NO]]);
    assert.match(analyticsConsentSql([YES]).text, /s\.consent @> '\{"v":1,"analytics":true\}'::jsonb/);
  });
});

describe("createConsentQueue", () => {
  it("batches a burst into one lookup, keeps the order and the time of each event", async () => {
    const sent: ServerEvent[] = [];
    let lookups = 0;
    const q = createConsentQueue({ allowed: async (refs) => (lookups++, allowed(refs)), send: (e) => sent.push(e), delayMs: 60_000 });
    const before = Date.now();
    q.push(ev("one", YES));
    q.push(ev("two", NO));
    q.push(ev("three", YES));
    assert.equal(sent.length, 0, "nothing leaves before the lookup");
    await q.drain();
    assert.deepEqual(sent.map((e) => e.event), ["one", "three"]);
    assert.equal(lookups, 1);
    assert.ok(sent[0]!.timestamp!.getTime() >= before);
    await q.drain();
    assert.equal(lookups, 1, "an empty queue asks nothing");
  });

  it("sends by itself after the delay, and at once when a batch is full", async () => {
    const sent: string[] = [];
    const timed = createConsentQueue({ allowed, send: (e) => sent.push(e.event), delayMs: 5 });
    timed.push(ev("timed", YES));
    const started = Date.now();
    while (sent.length === 0 && Date.now() - started < 2_000) await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(sent, ["timed"]);
    const full = createConsentQueue({ allowed, send: (e) => sent.push(e.event), delayMs: 60_000, maxBatch: 2 });
    full.push(ev("a", YES));
    full.push(ev("b", YES));
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(sent, ["timed", "a", "b"]);
  });

  it("drops new events while too many wait, and survives a failing send", async () => {
    const sent: string[] = [];
    const errors: unknown[] = [];
    const q = createConsentQueue({
      allowed,
      send: (e) => {
        if (e.event === "bad") throw new Error("posthog");
        sent.push(e.event);
      },
      onError: (e) => errors.push(e),
      delayMs: 60_000,
      maxWaiting: 3,
    });
    for (const name of ["bad", "a", "b", "late"]) q.push(ev(name, YES));
    await q.drain();
    assert.deepEqual(sent, ["a", "b"]);
    assert.equal(errors.length, 1);
  });
});
