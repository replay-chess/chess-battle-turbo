// lib/system/notice.server.ts (phase-11 plan §7.3 A6, §12.1 notice): what GET /api/system/notice and the gates read,
// end to end over a real getOps() (createOps) with the env fallback, OPS_OVERRIDE and an Edge Config document.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createOps, type EdgeOpsItems } from "./ops";
import { getActiveNotice, getNotice } from "./notice.server";

const NOW = Date.parse("2026-11-20T13:45:00Z");

function opsWith(env: Record<string, string | undefined>, edge?: EdgeOpsItems | (() => Promise<EdgeOpsItems>)) {
  let reads = 0;
  const { getOps } = createOps({
    env: () => env,
    now: () => NOW,
    readEdgeConfig: async () => {
      reads += 1;
      return typeof edge === "function" ? edge() : (edge ?? {});
    },
    testHooksEnabled: (e) => e.NEXT_PUBLIC_APP_ENV === "test" && e.ALLOW_TEST_HOOKS === "1",
    warn: () => undefined,
  });
  return { deps: { ops: getOps, now: () => NOW }, reads: () => reads };
}

const DOC = {
  v: 1,
  id: "2026-11-20-db-move",
  mode: "active",
  startsAt: "2026-11-20T13:30:00Z",
  endsAt: "2026-11-20T14:00:00Z",
  message: "We’re moving games to faster servers.",
  affects: ["online"],
};

describe("getNotice / getActiveNotice", () => {
  test("no Edge Config, no MAINTENANCE_MODE → null, and Edge Config is never read", async () => {
    const o = opsWith({ EDGE_CONFIG: "" }, DOC as EdgeOpsItems);
    assert.equal(await getNotice(o.deps), null);
    assert.equal(o.reads(), 0);
  });

  test("env fallback MAINTENANCE_MODE=active → an active `all` notice ending an hour later", async () => {
    const o = opsWith({ MAINTENANCE_MODE: "active" });
    const n = await getActiveNotice(o.deps);
    assert.equal(n?.mode, "active");
    assert.deepEqual(n?.affects, ["all"]);
    assert.equal(n?.endsAt, new Date(NOW + 3_600_000).toISOString());
  });

  test("Edge Config document: parsed; an invalid one reads as none; MAINTENANCE_SOURCE=env never reads it", async () => {
    const good = opsWith({ EDGE_CONFIG: "https://edge-config.example/ecfg_x?token=t" }, { notice: DOC });
    assert.deepEqual((await getNotice(good.deps))?.affects, ["online"]);
    const bad = opsWith({ EDGE_CONFIG: "https://edge-config.example/ecfg_x?token=t" }, { notice: { ...DOC, affects: "online" } });
    assert.equal(await getNotice(bad.deps), null);
    const envOnly = opsWith({ EDGE_CONFIG: "https://edge-config.example/ecfg_x?token=t", MAINTENANCE_SOURCE: "env" }, { notice: DOC });
    assert.equal(await getNotice(envOnly.deps), null);
    assert.equal(envOnly.reads(), 0);
  });

  test("resolved: served for 10 min after its end, then null; never active", async () => {
    const resolved = { ...DOC, mode: "resolved", endsAt: "2026-11-20T13:40:00Z" };
    const o = opsWith({ EDGE_CONFIG: "x" }, { notice: resolved });
    assert.equal((await getNotice(o.deps))?.mode, "resolved");
    assert.equal(await getActiveNotice(o.deps), null);
    const old = opsWith({ EDGE_CONFIG: "x" }, { notice: { ...resolved, endsAt: "2026-11-20T13:30:00Z" } });
    assert.equal(await getNotice(old.deps), null);
  });

  test("OPS_OVERRIDE only with test hooks; a failing read is no notice (never throws)", async () => {
    const override = JSON.stringify({ notice: DOC });
    assert.equal((await getNotice(opsWith({ OPS_OVERRIDE: override, NEXT_PUBLIC_APP_ENV: "test", ALLOW_TEST_HOOKS: "1" }).deps))?.id, DOC.id);
    assert.equal(await getNotice(opsWith({ OPS_OVERRIDE: override, NEXT_PUBLIC_APP_ENV: "production" }).deps), null);
    assert.equal(await getNotice({ ops: async () => Promise.reject(new Error("down")), now: () => NOW }), null);
  });
});
