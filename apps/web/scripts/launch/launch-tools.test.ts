// B-L1 system-users, B-L2 reconcile-billing, B-L3 posthog-alias and audit-note: pure rules, the host rules, and the
// outside parties through their local stand-ins (the PostHog sink; a provider double speaking the neutral billing
// types) with a database double for the rows. The same tools on a real database: launch-tools.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createPosthogSink } from "../../e2e/mocks/posthog-sink";
import { main as auditNoteMain, parseArgs as auditNoteArgs, parseMeta } from "./audit-note";
import { ALIAS_USERS_SQL, apiHost, batches, captureHost, eventsFor, existingPersons, lookupQuery, runAlias, type AliasUser } from "./posthog-alias";
import { compareAll, differingFields, storedHasEnded, type StoredSubscription } from "./reconcile-billing";
import { verified } from "./system-users";
import type { ReconcileProvider } from "./lib/billing-reconcile";
import { reconcileGate } from "./lib/reconcile-gate";
import { BillingProviderError, type SubscriptionSnapshot } from "../../lib/billing/providers/types";

describe("system-users (B-L1)", () => {
  it("verified: both present, both prefixed, the demo account inactive", () => {
    assert.equal(verified({ present: 2, notPrefixed: 0, activeDemo: 0 }), true);
    assert.equal(verified({ present: 1, notPrefixed: 0, activeDemo: 0 }), false);
    assert.equal(verified({ present: 2, notPrefixed: 1, activeDemo: 0 }), false);
    assert.equal(verified({ present: 2, notPrefixed: 0, activeDemo: 1 }), false);
  });
});

describe("audit-note", () => {
  it("accepts only the listed actions and meta of numbers, booleans and short tokens", () => {
    assert.deepEqual(parseMeta(["tables=52", "ok=true", "variant=early", "ratio=0.5"]), { tables: 52, ok: true, variant: "early", ratio: 0.5 });
    assert.throws(() => parseMeta(["who=someone@example.test"]), /only numbers, booleans/);
    assert.throws(() => parseMeta(["Bad Key=1"]), /short identifier/);
    assert.throws(() => auditNoteArgs(["--action", "account.deleted"]), /--action must be one of/);
    const a = auditNoteArgs(["--action", "backup.restore_drill", "--meta", "tables=52"]);
    assert.equal(a.apply, false);
    assert.equal(a.action, "backup.restore_drill");
  });

  it("a dry run writes nothing and needs only the guarded target", async () => {
    const lines: string[] = [];
    const prev = process.env.PROD_DIRECT_URL;
    process.env.PROD_DIRECT_URL = "postgresql://u:p@127.0.0.1:1/none";
    try {
      assert.equal(await auditNoteMain(["--action", "launch.rehearsal", "--meta", "run=1"], (s) => lines.push(s)), 0);
    } finally {
      if (prev === undefined) delete process.env.PROD_DIRECT_URL;
      else process.env.PROD_DIRECT_URL = prev;
    }
    assert.ok(lines.some((l) => /dry run: nothing written/.test(l)));
    assert.equal(await auditNoteMain(["--action", "nope"], () => undefined), 2);
  });
});

describe("posthog-alias (B-L3)", () => {
  const u = (i: number, admin = false): AliasUser => ({ referenceId: `cref${i}`, googleId: `user_old${i}`, createdAt: new Date("2026-03-04T05:06:07Z"), admin });

  it("two events per user: $create_alias (new distinct id, old alias) and $set of the legacy person properties", () => {
    const [alias, set] = eventsFor(u(1, true), new Date("2026-12-16T00:00:00Z"));
    assert.deepEqual(alias, { event: "$create_alias", distinct_id: "cref1", properties: { distinct_id: "cref1", alias: "user_old1", $lib: "replay-launch-alias" }, timestamp: "2026-12-16T00:00:00.000Z" });
    assert.deepEqual((set!.properties as { $set: unknown }).$set, { legacy_user: true, legacy_joined_at: "2026-03-04", is_internal: true });
    assert.ok(!("is_internal" in ((eventsFor(u(2), new Date())[1]!.properties as { $set: object }).$set)));
    assert.deepEqual(batches([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
    assert.match(ALIAS_USERS_SQL, /NOT LIKE 'system:%'/);
    assert.match(ALIAS_USERS_SQL, /s\.consent @> '\{"v":1,"analytics":true\}'::jsonb/, "only people whose stored choice allows analytics");
  });

  it("host rules: a loopback sink always; another host only to apply with the window flag and a listed host", () => {
    assert.equal(captureHost({ POSTHOG_HOST: "http://127.0.0.1:4011" }, [], true).loopback, true);
    assert.equal(captureHost({}, [], false).host, "us.i.posthog.com");
    assert.throws(() => captureHost({}, [], true), /i-am-in-the-window/);
    assert.throws(() => captureHost({}, ["--i-am-in-the-window"], true), /LAUNCH_ALLOWED_HOSTS/);
    assert.equal(captureHost({ LAUNCH_ALLOWED_HOSTS: "us.i.posthog.com" }, ["--i-am-in-the-window"], true).loopback, false);
  });

  it("sends every event to the PostHog sink in batches of 100 and records one audit row", async () => {
    const sink = createPosthogSink();
    const port = await sink.listen(0, "127.0.0.1");
    try {
      const users = Array.from({ length: 120 }, (_, i) => u(i, i === 0));
      const writes: string[] = [];
      const db = {
        $queryRawUnsafe: async () => users,
        $executeRaw: async (s: { sql: string }) => (writes.push(s.sql), 1),
      } as never;
      const everyone = async (ids: readonly string[]) => new Set(ids);
      const r = await runAlias(db, { apply: true, origin: `http://127.0.0.1:${port}`, apiKey: "phc_local_sink", lookup: everyone, sleep: async () => undefined });
      assert.deepEqual(r, { users: 120, persons: 120, events: 240, sent: 240, failedBatches: 0 });
      assert.equal(sink.events.filter((e) => e.event === "$create_alias").length, 120);
      assert.equal(sink.events.filter((e) => e.event === "$set").length, 120);
      assert.equal(new Set(sink.events.map((e) => e.path)).size, 1);
      assert.equal(writes.length, 1);
      assert.match(writes[0]!, /INSERT INTO audit_logs/);
      const dry = await runAlias(db, { apply: false, origin: `http://127.0.0.1:${port}`, apiKey: undefined, lookup: null });
      assert.deepEqual(dry, { users: 120, persons: null, events: 240, sent: 0, failedBatches: 0 });
      await assert.rejects(runAlias(db, { apply: true, origin: `http://127.0.0.1:${port}`, apiKey: "k", lookup: null }), /persons lookup/);
    } finally {
      sink.server.close();
    }
  });

  it("only users whose old distinct id is already a PostHog person get events (verify-1 security F4)", async () => {
    const sink = createPosthogSink();
    const port = await sink.listen(0, "127.0.0.1");
    try {
      const origin = `http://127.0.0.1:${port}`;
      // The old site's persons: users 0-4 sent events under their old ids; 5-9 never did (no consent, never visited).
      await fetch(`${origin}/batch/`, { method: "POST", body: JSON.stringify({ api_key: "k", batch: [0, 1, 2, 3, 4].map((i) => ({ event: "$pageview", distinct_id: `user_old${i}` })) }) });
      const users = Array.from({ length: 10 }, (_, i) => u(i));
      const db = { $queryRawUnsafe: async () => users, $executeRaw: async () => 1 } as never;
      const lookup = (ids: readonly string[]) => existingPersons(ids, { origin, projectId: "1", personalKey: "phx_local" });
      const r = await runAlias(db, { apply: true, origin, apiKey: "phc_local_sink", lookup, sleep: async () => undefined });
      assert.deepEqual(r, { users: 10, persons: 5, events: 10, sent: 10, failedBatches: 0 });
      const aliased = sink.events.filter((e) => e.event === "$create_alias").map((e) => (e.properties as { alias: string }).alias).sort();
      assert.deepEqual(aliased, ["user_old0", "user_old1", "user_old2", "user_old3", "user_old4"]);
      assert.equal(sink.events.filter((e) => e.event === "$set").length, 5, "no $set for a user PostHog never saw");
      await assert.rejects(existingPersons(["x"], { origin: `${origin}/nope`, projectId: "1", personalKey: "k" }), /lookup answered 404/);
      assert.equal(lookupQuery(["a'b", "c\\d"]), "SELECT distinct_id FROM person_distinct_ids WHERE distinct_id IN ('a\\'b', 'c\\\\d')");
      assert.equal(apiHost({}, [], false).host, "us.posthog.com");
      assert.throws(() => apiHost({ POSTHOG_API_HOST: "https://eu.posthog.com" }, [], true), /i-am-in-the-window/);
    } finally {
      sink.server.close();
    }
  });
});

describe("reconcile gate (security review H1: failedReads = 0 is a hard launch gate)", () => {
  it("passes only with 0 failed reads AND 0 differences; failed reads come first; missing counts never pass", () => {
    assert.deepEqual(reconcileGate({ differences: 0, failedReads: 0 }), { ok: true, reason: null });
    const reads = reconcileGate({ differences: 0, failedReads: 1 });
    assert.equal(reads.ok, false);
    assert.match(reads.reason!, /1 failed read.*launch stops/);
    assert.match(reconcileGate({ differences: 2, failedReads: 3 }).reason!, /^3 failed read/);
    assert.equal(reconcileGate({ differences: 1, failedReads: 0 }).ok, false);
    assert.equal(reconcileGate({ differences: 0 }).ok, false, "a summary without failedReads is not a pass");
    assert.equal(reconcileGate(null).ok, false);
    assert.equal(reconcileGate({ differences: 0, failedReads: -1 }).ok, false);
  });
});

describe("reconcile-billing (B-L2)", () => {
  const stored =(over: Partial<StoredSubscription> = {}): StoredSubscription => ({
    id: 1n,
    referenceId: "cref1",
    subscriptionId: "sub_1",
    subscriptionStatus: "active",
    currentPeriodEnd: new Date("2027-01-05T00:00:00.000Z"),
    cancelAtPeriodEnd: false,
    subscriptionProductId: "pdt_monthly",
    ...over,
  });
  const snap = (over: Partial<SubscriptionSnapshot> = {}): SubscriptionSnapshot => ({
    subscriptionId: "sub_1",
    customerId: "cus_1",
    customerRef: "cref1",
    customerEmail: "x@test.invalid",
    productId: "pdt_monthly",
    status: "active",
    providerStatus: "active",
    currentPeriodEnd: new Date("2027-01-05T00:00:00.000Z"),
    currentPeriodStart: new Date("2026-12-05T00:00:00.000Z"),
    cancelAtPeriodEnd: false,
    createdAt: null,
    endedAt: null,
    interval: "month",
    trial: null,
    providerTime: null,
    metadata: {},
    ...over,
  });

  it("compares status, period end (to the second) and the scheduled cancellation", () => {
    assert.deepEqual(differingFields(stored(), snap()), []);
    assert.deepEqual(differingFields(stored(), snap({ currentPeriodEnd: new Date("2027-01-05T00:00:00.400Z") })), []);
    assert.deepEqual(differingFields(stored(), snap({ status: "past_due", cancelAtPeriodEnd: true })), ["subscriptionStatus", "cancelAtPeriodEnd"]);
    assert.deepEqual(differingFields(stored(), snap({ currentPeriodEnd: new Date("2027-02-05T00:00:00.000Z") })), ["currentPeriodEnd"]);
    assert.deepEqual(differingFields(stored({ currentPeriodEnd: null }), snap()), ["currentPeriodEnd"]);
  });

  it("an ended row is one with an ended status and no period left", () => {
    const now = new Date("2027-01-10T00:00:00.000Z");
    assert.equal(storedHasEnded(stored({ subscriptionStatus: "expired" }), now), true);
    assert.equal(storedHasEnded(stored({ subscriptionStatus: "cancelled", currentPeriodEnd: null }), now), true);
    assert.equal(storedHasEnded(stored({ subscriptionStatus: "cancelled", currentPeriodEnd: new Date("2027-02-01T00:00:00Z") }), now), false, "access left");
    assert.equal(storedHasEnded(stored({ subscriptionStatus: "active" }), now), false);
    assert.equal(storedHasEnded(stored({ subscriptionStatus: "past_due" }), now), false);
  });

  it("reads every stored subscription through the provider at its spacing; a gone, ended row is `ended`, a gone live one a failed read", async () => {
    const now = new Date("2027-01-10T00:00:00.000Z");
    const rowsOf = [
      stored(),
      stored({ id: 2n, referenceId: "cref2", subscriptionId: "sub_2" }),
      stored({ id: 3n, referenceId: "cref3", subscriptionId: "sub_missing" }),
      stored({ id: 4n, referenceId: "cref4", subscriptionId: "sub_gone", subscriptionStatus: "expired", currentPeriodEnd: new Date("2026-11-01T00:00:00Z") }),
      stored({ id: 5n, referenceId: "cref5", subscriptionId: "sub_down" }),
    ];
    const db = { $queryRawUnsafe: async () => rowsOf } as never;
    const waits: number[] = [];
    const provider: ReconcileProvider = {
      id: "test",
      mode: "local",
      host: "127.0.0.1",
      spacingMs: 200,
      async retrieve(id) {
        if (id === "sub_missing" || id === "sub_gone") throw new BillingProviderError("not found", "not_found", 404);
        if (id === "sub_down") throw new BillingProviderError("provider unreachable", "unavailable");
        return id === "sub_2" ? snap({ subscriptionId: id, status: "past_due" }) : snap({ subscriptionId: id });
      },
    };
    const failed: string[] = [];
    const r = await compareAll(db, provider, { sleep: async (ms) => void waits.push(ms), onError: (ref) => failed.push(ref), now });
    assert.equal(r.checked, 2);
    assert.equal(r.ended, 1);
    assert.equal(r.failedReads, 2);
    assert.deepEqual(failed, ["cref3", "cref5"]);
    assert.deepEqual(r.differences.map((d) => [d.ref, d.fields]), [["cref2", ["subscriptionStatus"]]]);
    assert.equal(waits.length, 5);
    assert.ok(waits.every((w) => w > 0 && w <= 200));
  });
});
