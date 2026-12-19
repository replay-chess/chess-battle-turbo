// B-L1 system-users, B-L2 reconcile-billing, B-L3 posthog-alias and audit-note: pure rules, the host rules, and the
// outside parties through their local stand-ins (the PostHog sink, the upstream mock's Dodo endpoints) with a database
// double for the rows. The same tools on a real database: launch-tools.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createPosthogSink } from "../../e2e/mocks/posthog-sink";
import { main as auditNoteMain, parseArgs as auditNoteArgs, parseMeta } from "./audit-note";
import { ALIAS_USERS_SQL, apiHost, batches, captureHost, eventsFor, existingPersons, lookupQuery, runAlias, type AliasUser } from "./posthog-alias";
import { compareAll, differingFields, type StoredSubscription } from "./reconcile-billing";
import { verified } from "./system-users";
import type { ProviderSnapshot, ReconcileProvider } from "./lib/provider-dodo";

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

describe("reconcile-billing (B-L2)", () => {
  const stored = (over: Partial<StoredSubscription> = {}): StoredSubscription => ({
    id: 1n,
    referenceId: "cref1",
    subscriptionId: "sub_1",
    subscriptionStatus: "active",
    currentPeriodEnd: new Date("2027-01-05T00:00:00.000Z"),
    cancelAtPeriodEnd: false,
    subscriptionProductId: "pdt_legacy",
    ...over,
  });
  const snap = (over: Partial<ProviderSnapshot> = {}): ProviderSnapshot => ({
    subscription_id: "sub_1",
    product_id: "pdt_legacy",
    status: "active",
    next_billing_date: "2027-01-05T00:00:00.000Z",
    cancel_at_next_billing_date: false,
    customer: { customer_id: "cus_1", email: "x@test.invalid" },
    ...over,
  });

  it("compares status, period end (to the second) and the scheduled cancellation", () => {
    assert.deepEqual(differingFields(stored(), snap()), []);
    assert.deepEqual(differingFields(stored(), snap({ next_billing_date: "2027-01-05T00:00:00.400Z" })), []);
    assert.deepEqual(differingFields(stored(), snap({ status: "cancelled", cancel_at_next_billing_date: true })), ["subscriptionStatus", "cancelAtPeriodEnd"]);
    assert.deepEqual(differingFields(stored(), snap({ next_billing_date: "2027-02-05T00:00:00.000Z" })), ["currentPeriodEnd"]);
    assert.deepEqual(differingFields(stored({ currentPeriodEnd: null }), snap()), ["currentPeriodEnd"]);
  });

  it("reads every stored subscription through the provider at its spacing, counts legacy ones, survives a failed read", async () => {
    const rowsOf = [stored(), stored({ id: 2n, referenceId: "cref2", subscriptionId: "sub_2", subscriptionProductId: "pdt_monthly" }), stored({ id: 3n, referenceId: "cref3", subscriptionId: "sub_missing" })];
    const db = { $queryRawUnsafe: async () => rowsOf } as never;
    const waits: number[] = [];
    const provider: ReconcileProvider = {
      id: "test",
      mode: "local",
      host: "127.0.0.1",
      spacingMs: 200,
      legacyProductIds: ["pdt_legacy"],
      async retrieve(id) {
        if (id === "sub_missing") throw Object.assign(new Error("404"), { name: "NotFoundError" });
        return id === "sub_2" ? snap({ subscription_id: id, status: "on_hold" }) : snap({ subscription_id: id });
      },
    };
    const failed: string[] = [];
    const r = await compareAll(db, provider, { sleep: async (ms) => void waits.push(ms), onError: (ref) => failed.push(ref) });
    assert.equal(r.checked, 2);
    assert.equal(r.legacy, 1);
    assert.equal(r.failedReads, 1);
    assert.deepEqual(failed, ["cref3"]);
    assert.deepEqual(r.differences.map((d) => [d.ref, d.fields]), [["cref2", ["subscriptionStatus"]]]);
    assert.equal(waits.length, 3);
    assert.ok(waits.every((w) => w > 0 && w <= 200));
  });
});
