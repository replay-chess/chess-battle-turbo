// lib/offline/telemetry.ts: the bucket helpers agree with the analytics registry, and every update/offline event the
// client sends parses against its zod schema (closed property sets, phase-11 plan §10.1).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EVENTS, offlineMsBucket } from "@repo/analytics";
import { waitedBucket } from "../pwa/update-machine";
import { offlineBucket } from "./telemetry";

describe("offline and update telemetry", () => {
  it("buckets match the registry", () => {
    for (const ms of [0, 9_999, 10_000, 59_999, 60_000, 599_999, 600_000, 3_599_999, 3_600_000, 10 ** 9]) {
      assert.equal(offlineBucket(ms), offlineMsBucket(ms), String(ms));
      assert.ok(EVENTS.pwa_update_applied.safeParse({ deferred_in_game: true, waited_ms_bucket: waitedBucket(ms) }).success);
    }
  });
  it("the props the client sends parse", () => {
    assert.ok(EVENTS.offline_viewed.safeParse({ path_template: "/games" }).success);
    assert.ok(EVENTS.offline_item_opened.safeParse({ kind: "bank" }).success);
    assert.ok(EVENTS.offline_back_online.safeParse({ offline_ms_bucket: offlineBucket(5_000) }).success);
    for (const source of ["sw", "poll", "socket", "chunk"]) {
      assert.ok(EVENTS.pwa_update_shown.safeParse({ source, deferred_in_game: false }).success, source);
    }
    assert.ok(EVENTS.pwa_update_later.safeParse({}).success);
  });
});
