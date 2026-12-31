// prefs_synced_remote (phase-10 plan §10.1; verify-1 M5): sampled one in ten, only when the remote version made the tab
// refetch, with the lag from the server document's updatedAt, clamped to [0, 1 h].
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { remoteSyncTarget } from "./remote-telemetry";

describe("prefs_synced_remote", () => {
  it("reports the lag of a refetched remote change, sampled, never for a skipped event", async () => {
    const tracked: number[] = [];
    let refetch = true;
    let roll = 0.05;
    const resyncs: string[] = [];
    const target = remoteSyncTarget(
      { onRemoteVersion: async () => refetch, onResync: async () => void resyncs.push("r") },
      { lastServerAt: () => "2026-12-02T10:00:00.000Z", track: (ms) => tracked.push(ms), now: () => Date.parse("2026-12-02T10:00:01.250Z"), random: () => roll },
    );
    assert.equal(await target.onRemoteVersion(4), true);
    assert.deepEqual(tracked, [1250]);
    roll = 0.5;
    await target.onRemoteVersion(5);
    assert.deepEqual(tracked, [1250], "outside the 10 % sample");
    roll = 0.01;
    refetch = false;
    assert.equal(await target.onRemoteVersion(6), false);
    assert.deepEqual(tracked, [1250], "no refetch, no event");
    await target.onResync();
    assert.deepEqual(resyncs, ["r"]);
  });

  it("clamps the lag into the schema's range", async () => {
    const tracked: number[] = [];
    const t = remoteSyncTarget(
      { onRemoteVersion: async () => true, onResync: async () => {} },
      { lastServerAt: () => "2026-12-01T00:00:00.000Z", track: (ms) => tracked.push(ms), now: () => Date.parse("2026-12-02T10:00:00.000Z"), random: () => 0 },
    );
    await t.onRemoteVersion(1);
    assert.deepEqual(tracked, [3_600_000]);
  });
});
