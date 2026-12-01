import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TC_PRESET_KEYS, TC_PRESET_SECONDS } from "@repo/contracts/http/preferences";
import { presetOfLegacy, queueTargetOf } from "./target";

describe("/queue → the v3 queue (phase-09 plan §7.6)", () => {
  it("maps the plan's example: time=300&increment=3&legend=x → tc=5%2B3&pos=legend", () => {
    assert.equal(queueTargetOf({ time: "300", increment: "3", legend: "x" }), "/play/online?tc=5%2B3&pos=legend");
  });

  it("the command palette's Quick Match link (no legend) starts from the standard position", () => {
    assert.equal(queueTargetOf({ time: "300", increment: "3" }), "/play/online?tc=5%2B3&pos=start");
    assert.equal(queueTargetOf({ time: "300", increment: "3", legend: "" }), "/play/online?tc=5%2B3&pos=start");
  });

  it("every preset round-trips from its legacy seconds", () => {
    for (const key of TC_PRESET_KEYS) {
      const { initialSeconds, incrementSeconds } = TC_PRESET_SECONDS[key];
      assert.equal(presetOfLegacy(String(initialSeconds), String(incrementSeconds)), key);
      const url = new URL(queueTargetOf({ time: String(initialSeconds), increment: String(incrementSeconds) }), "https://x.test");
      assert.equal(url.pathname, "/play/online");
      assert.equal(url.searchParams.get("tc"), key);
    }
  });

  it("a time control outside the presets, or none, opens the hub's Online tab in one hop", () => {
    assert.equal(queueTargetOf({}), "/play?tab=online&pos=start");
    assert.equal(queueTargetOf({ time: "300", increment: "5" }), "/play?tab=online&pos=start"); // the legacy default 5+5
    assert.equal(queueTargetOf({ time: "90", increment: "0", legend: "c123" }), "/play?tab=online&pos=legend");
    assert.equal(queueTargetOf({ time: "0", increment: "0" }), "/play?tab=online&pos=start");
  });

  it("garbage never reaches the target URL", () => {
    for (const time of ["abc", "-300", "300.5", "1e3", "300<script>", "9999999"]) {
      assert.equal(presetOfLegacy(time, "3"), null, time);
    }
    assert.equal(presetOfLegacy("300", "x"), null);
    assert.equal(queueTargetOf({ time: "<b>", increment: "3", legend: "<script>" }), "/play?tab=online&pos=legend");
  });

  it("repeated params use the first value, as the legacy page's searchParams.get did", () => {
    assert.equal(queueTargetOf({ time: ["180", "600"], increment: ["2", "0"] }), "/play/online?tc=3%2B2&pos=start");
  });
});
