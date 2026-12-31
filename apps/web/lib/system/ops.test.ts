// getOps() (phase-11 plan §12.1 `lib/system/ops.test.ts`; D10, D15): the adaptive memo (300 s with no notice, 120 s
// `scheduled`, 60 s `active`) on a fake clock, one Edge Config read per window, the env fallback, `MAINTENANCE_SOURCE=env`
// never reading Edge Config, `OPS_OVERRIDE` honoured only with test hooks on, and auth_custom_flows defaulting to false.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { testHooksEnabled } from "@/lib/env-server";
import {
  createOps,
  envNotice,
  memoWindowMs,
  OPS_MEMO_ACTIVE_MS,
  OPS_MEMO_ERROR_MS,
  OPS_MEMO_IDLE_MS,
  OPS_MEMO_SCHEDULED_MS,
  OPS_READ_TIMEOUT_MS,
  parseOpsOverride,
  type EdgeOpsItems,
} from "./ops";

const T0 = Date.parse("2026-11-20T12:00:00.000Z");

const NOTICE = {
  v: 1,
  id: "2026-11-20-db-move",
  mode: "scheduled",
  startsAt: "2026-11-20T13:00:00.000Z",
  endsAt: "2026-11-20T14:00:00.000Z",
  message: "We're moving games to faster servers.",
  affects: ["online"],
} as const;

type Env = Record<string, string | undefined>;

function harness(opts: { env?: Env; items?: EdgeOpsItems | (() => EdgeOpsItems | Promise<EdgeOpsItems>) } = {}) {
  let now = T0;
  let reads = 0;
  const warnings: string[] = [];
  const env: Env = { EDGE_CONFIG: "https://edge-config.example/ecfg_test?token=t", ...opts.env };
  let items = opts.items ?? {};
  const ops = createOps({
    env: () => env,
    now: () => now,
    readEdgeConfig: async () => {
      reads += 1;
      return typeof items === "function" ? items() : items;
    },
    testHooksEnabled,
    warn: (m) => warnings.push(m),
  });
  return {
    ...ops,
    env,
    warnings,
    get reads() {
      return reads;
    },
    advance(ms: number) {
      now += ms;
    },
    setItems(next: typeof items) {
      items = next;
    },
  };
}

describe("getOps: adaptive memo (D10)", () => {
  it("no notice: one Edge Config read per 300 s window", async () => {
    const h = harness({ items: { flags: { auth_custom_flows: true } } });
    assert.deepEqual(await h.getOps(), { notice: null, flags: { auth_custom_flows: true }, source: "edge" });
    h.advance(OPS_MEMO_IDLE_MS - 1);
    await h.getOps();
    assert.equal(h.reads, 1, "still inside the window");
    h.advance(1);
    await h.getOps();
    assert.equal(h.reads, 2, "the window ended");
  });

  it("scheduled: 120 s; active: 60 s", async () => {
    const h = harness({ items: { notice: NOTICE } });
    assert.equal((await h.getOps()).notice?.mode, "scheduled");
    h.setItems({ notice: { ...NOTICE, mode: "active" } });
    h.advance(OPS_MEMO_SCHEDULED_MS - 1);
    assert.equal((await h.getOps()).notice?.mode, "scheduled", "the scheduled value is kept for 120 s");
    h.advance(1);
    assert.equal((await h.getOps()).notice?.mode, "active");
    assert.equal(h.reads, 2);
    h.advance(OPS_MEMO_ACTIVE_MS - 1);
    await h.getOps();
    assert.equal(h.reads, 2);
    h.advance(1);
    await h.getOps();
    assert.equal(h.reads, 3, "active is re-read every 60 s");
    assert.equal(memoWindowMs(null), 300_000);
    assert.equal(memoWindowMs({ ...NOTICE, mode: "resolved", affects: ["online"] }), 300_000);
  });

  it("concurrent callers share one read", async () => {
    const h = harness({ items: async () => ({ notice: NOTICE }) });
    const all = await Promise.all([h.getOps(), h.getOps(), h.getOps()]);
    assert.equal(h.reads, 1);
    assert.ok(all.every((o) => o.notice?.id === NOTICE.id));
  });

  it("a failed read keeps the last good value and retries after 60 s", async () => {
    const h = harness({ items: { notice: { ...NOTICE, mode: "active" } } });
    assert.equal((await h.getOps()).notice?.mode, "active");
    h.setItems(() => {
      throw new Error("edge config unreachable");
    });
    h.advance(OPS_MEMO_ACTIVE_MS);
    assert.equal((await h.getOps()).notice?.mode, "active", "last good value");
    h.advance(OPS_MEMO_ERROR_MS - 1);
    await h.getOps();
    assert.equal(h.reads, 2);
    h.advance(1);
    await h.getOps();
    assert.equal(h.reads, 3);
    assert.equal(h.warnings.length, 1, "the failure is reported once");
    assert.doesNotMatch(h.warnings[0]!, /edge-config\.example|token/, "never the connection string");
  });

  it("regression: staging 2026-12-04 F2 — a read that hangs is given up after the budget (last good value, retried later)", async () => {
    let hang = false;
    let reads = 0;
    let now = T0;
    const warnings: string[] = [];
    const ops = createOps({
      env: () => ({ EDGE_CONFIG: "https://edge-config.example/ecfg_test?token=t", MAINTENANCE_MODE: "active" }),
      now: () => now,
      readEdgeConfig: async () => {
        reads += 1;
        if (hang) return new Promise<EdgeOpsItems>(() => undefined);
        return { notice: { ...NOTICE, mode: "scheduled" } };
      },
      testHooksEnabled,
      warn: (m) => warnings.push(m),
      readTimeoutMs: 30,
    });
    assert.equal((await ops.getOps()).notice?.mode, "scheduled");
    hang = true;
    now += OPS_MEMO_ACTIVE_MS * 10;
    const t0 = Date.now();
    const got = await ops.getOps();
    assert.ok(Date.now() - t0 < 1_000, "the request is not held by the hung read");
    assert.equal(got.notice?.mode, "scheduled", "the last good value answers");
    assert.equal(reads, 2);
    assert.equal(warnings.length, 1);
    assert.ok(OPS_READ_TIMEOUT_MS <= 2_000);
  });

  it("a failed first read falls back to the env", async () => {
    const h = harness({
      env: { MAINTENANCE_MODE: "active" },
      items: () => {
        throw new Error("down");
      },
    });
    const ops = await h.getOps();
    assert.equal(ops.source, "env");
    assert.equal(ops.notice?.mode, "active");
    assert.equal(ops.flags.auth_custom_flows, false);
  });
});

describe("getOps: values", () => {
  it("auth_custom_flows defaults to false: no key, no flags, a non-boolean", async () => {
    for (const items of [{}, { flags: null }, { flags: {} }, { flags: { auth_custom_flows: "true" } }, { flags: { auth_custom_flows: 1 } }]) {
      const h = harness({ items });
      assert.equal((await h.getOps()).flags.auth_custom_flows, false, JSON.stringify(items));
    }
  });

  it("an invalid notice reads as none (reported once, never thrown)", async () => {
    const h = harness({ items: { notice: { ...NOTICE, mode: "paused" } } });
    assert.equal((await h.getOps()).notice, null);
    const g = harness({ items: { notice: "maintenance tonight" } });
    assert.equal((await g.getOps()).notice, null);
    assert.equal(h.warnings.length, 1);
  });

  it("without EDGE_CONFIG (local, CI) Edge Config is never read; the env decides", async () => {
    const h = harness({ env: { EDGE_CONFIG: undefined }, items: { flags: { auth_custom_flows: true } } });
    assert.deepEqual(await h.getOps(), { notice: null, flags: { auth_custom_flows: false }, source: "env" });
    assert.equal(h.reads, 0);
  });

  it("MAINTENANCE_SOURCE=env never calls Edge Config, even when it is configured", async () => {
    const h = harness({ env: { MAINTENANCE_SOURCE: "env", MAINTENANCE_MODE: "active", MAINTENANCE_ENDS_AT: "2026-11-20T14:00:00Z" } });
    const ops = await h.getOps();
    assert.equal(h.reads, 0);
    assert.equal(ops.notice?.id, "env-maintenance");
    assert.equal(ops.notice?.endsAt, "2026-11-20T14:00:00.000Z");
  });
});

describe("envNotice (the fallback)", () => {
  it("off, unset and unknown modes are no notice", () => {
    for (const mode of [undefined, "", "off", "on", "true"]) assert.equal(envNotice({ MAINTENANCE_MODE: mode }, T0), null, String(mode));
  });

  it("active starts now and ends an hour later unless MAINTENANCE_ENDS_AT says otherwise", () => {
    const n = envNotice({ MAINTENANCE_MODE: "active" }, T0)!;
    assert.equal(n.mode, "active");
    assert.equal(n.startsAt, "2026-11-20T12:00:00.000Z");
    assert.equal(n.endsAt, "2026-11-20T13:00:00.000Z");
    assert.deepEqual(n.affects, ["all"]);
    assert.equal(envNotice({ MAINTENANCE_MODE: "active", MAINTENANCE_ENDS_AT: "2026-11-20T12:30:00Z" }, T0)!.endsAt, "2026-11-20T12:30:00.000Z");
    assert.equal(envNotice({ MAINTENANCE_MODE: "active", MAINTENANCE_ENDS_AT: "garbage" }, T0)!.endsAt, "2026-11-20T13:00:00.000Z");
    assert.equal(envNotice({ MAINTENANCE_MODE: "active", MAINTENANCE_ENDS_AT: "2026-11-20T11:00:00Z" }, T0)!.endsAt, "2026-11-20T13:00:00.000Z", "an end before the start is ignored");
  });

  it("scheduled needs MAINTENANCE_STARTS_AT; MAINTENANCE_AFFECTS picks the areas", () => {
    assert.equal(envNotice({ MAINTENANCE_MODE: "scheduled" }, T0), null);
    const n = envNotice({ MAINTENANCE_MODE: "Scheduled", MAINTENANCE_STARTS_AT: "2026-11-20T13:00:00Z", MAINTENANCE_AFFECTS: "import, online, nonsense" }, T0)!;
    assert.equal(n.mode, "scheduled");
    assert.equal(n.startsAt, "2026-11-20T13:00:00.000Z");
    assert.deepEqual(n.affects, ["import", "online"]);
  });
});

describe("OPS_OVERRIDE (test-hook registry `ops-override`)", () => {
  const override = JSON.stringify({ notice: { ...NOTICE, mode: "active", affects: ["all"] }, flags: { auth_custom_flows: true } });

  it("is honoured with APP_ENV test|dev and ALLOW_TEST_HOOKS=1", async () => {
    for (const appEnv of ["test", "dev"]) {
      const h = harness({ env: { NEXT_PUBLIC_APP_ENV: appEnv, ALLOW_TEST_HOOKS: "1", OPS_OVERRIDE: override } });
      const ops = await h.getOps();
      assert.equal(ops.notice?.mode, "active", appEnv);
      assert.equal(ops.flags.auth_custom_flows, true, appEnv);
    }
  });

  it("is ignored in production, without ALLOW_TEST_HOOKS, or with APP_ENV unset", async () => {
    for (const env of [
      { NEXT_PUBLIC_APP_ENV: "production", ALLOW_TEST_HOOKS: "1" },
      { NEXT_PUBLIC_APP_ENV: "test" },
      { ALLOW_TEST_HOOKS: "1" },
    ]) {
      const h = harness({ env: { ...env, OPS_OVERRIDE: override } });
      const ops = await h.getOps();
      assert.equal(ops.notice, null, JSON.stringify(env));
      assert.equal(ops.flags.auth_custom_flows, false, JSON.stringify(env));
    }
  });

  it("applies per key over the source value, and clears a notice with null", async () => {
    const hooks = { NEXT_PUBLIC_APP_ENV: "test", ALLOW_TEST_HOOKS: "1" };
    const flagsOnly = harness({ env: { ...hooks, OPS_OVERRIDE: '{"flags":{"auth_custom_flows":false}}' }, items: { notice: NOTICE, flags: { auth_custom_flows: true } } });
    const a = await flagsOnly.getOps();
    assert.equal(a.notice?.id, NOTICE.id, "the source notice stays");
    assert.equal(a.flags.auth_custom_flows, false);
    const cleared = harness({ env: { ...hooks, OPS_OVERRIDE: '{"notice":null}' }, items: { notice: NOTICE } });
    assert.equal((await cleared.getOps()).notice, null);
  });

  it("a malformed override is ignored (reported once), never half-applied", async () => {
    assert.equal(parseOpsOverride("{not json"), null);
    assert.equal(parseOpsOverride("[]"), null);
    assert.equal(parseOpsOverride(JSON.stringify({ notice: { ...NOTICE, affects: [] }, flags: { auth_custom_flows: true } })), null);
    assert.equal(parseOpsOverride(""), null);
    const h = harness({ env: { NEXT_PUBLIC_APP_ENV: "test", ALLOW_TEST_HOOKS: "1", OPS_OVERRIDE: "{not json" }, items: { flags: { auth_custom_flows: true } } });
    assert.equal((await h.getOps()).flags.auth_custom_flows, true);
    await h.getOps();
    assert.equal(h.warnings.length, 1);
  });
});
