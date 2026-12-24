// The reports panel's target links (phase-12 plan §4.15 "+ link"; verify-1 UI finding 13).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ReportRow } from "@repo/contracts/http/admin";
import { ageOf, sharedPositionCode, targetHref } from "./ReportsTable";

const REF = "cmxqozqls7000a1b2c3d4e5f6";
const row = (targetType: ReportRow["targetType"], targetRef = REF) => ({ targetType, targetRef }) as ReportRow;

describe("admin reports", () => {
  it("links a player, a position and a game; other kinds have no page", () => {
    assert.equal(targetHref(row("user")), `/profile/${REF}`);
    assert.equal(targetHref(row("position")), `/admin/positions?selected=${REF}`);
    assert.equal(targetHref(row("position", "8kq2xh4m")), "/s/8kq2xh4m", "a shared position");
    assert.equal(sharedPositionCode(row("position", "8kq2xh4m")), "8kq2xh4m", "Take Down is offered");
    assert.equal(sharedPositionCode(row("position")), null, "not for a catalogue position");
    assert.equal(targetHref(row("game")), `/game/${REF}`);
    assert.equal(targetHref(row("mistake")), null);
    assert.equal(targetHref(row("game", "../../admin")), null, "only a well-formed ref becomes a path");
  });
  it("ages", () => {
    const now = Date.parse("2026-12-17T10:00:00Z");
    assert.equal(ageOf("2026-12-17T09:57:00Z", now), "3 min");
    assert.equal(ageOf("2026-12-17T05:00:00Z", now), "5 h");
    assert.equal(ageOf("2026-12-15T10:00:00Z", now), "2 d");
  });
});
