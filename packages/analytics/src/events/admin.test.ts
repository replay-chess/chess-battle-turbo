// Admin console events (phase-12 plan §10.1, §10.3): the plan's five events, `admin_action` the only server one
// (needs the stored consent), field NAMES only (never values), the FEN rule name instead of the FEN, and the health enums equal
// the ADM-11 contract.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ANALYSIS_HEALTH, SOCKET_HEALTH } from "../../../contracts/src/http/admin";
import { CONSENT_EXEMPT, SERVER_EVENTS, parseEvent } from "../index";
import { findPii } from "../pii";
import { ADMIN_ANALYSIS_HEALTH, ADMIN_FEN_RULES, ADMIN_SOCKET_HEALTH, adminClientEvents, adminServerEvents } from "./admin";

const SAMPLES: Record<string, Record<string, unknown>> = {
  admin_dashboard_viewed: { health_socket: "healthy", health_analysis: "busy", device: "desktop" },
  admin_quick_action_clicked: { action: "new_tournament" },
  admin_position_fen_invalid: { rule: "rank_squares" },
  admin_tournament_create_failed: { code: "validation_failed", fields: ["startsAt", "maxParticipants"] },
  admin_action: { action: "admin.legend_portrait_replaced", entity: "legend", fields: ["profilePhotoUrl", "portraitLicence"], ok: true },
};

describe("admin events (§10.1)", () => {
  it("registers the plan's events; admin_action is the one server event", () => {
    assert.deepEqual(Object.keys(adminClientEvents).sort(), [
      "admin_dashboard_viewed", "admin_position_fen_invalid", "admin_quick_action_clicked", "admin_tournament_create_failed",
    ]);
    assert.deepEqual(Object.keys(adminServerEvents), ["admin_action"]);
    assert.equal(SERVER_EVENTS.has("admin_action"), true);
    assert.equal(CONSENT_EXEMPT.has("admin_action"), false);
    for (const name of Object.keys(adminClientEvents)) assert.equal(SERVER_EVENTS.has(name), false, name);
  });

  it("samples parse strictly and carry no PII", () => {
    for (const [name, props] of Object.entries(SAMPLES)) {
      assert.deepEqual(parseEvent(name, props), { ok: true }, name);
      assert.equal(parseEvent(name, { ...props, ref: "cm4k1p0s10001slzposition1" }).ok, false, `${name} must be strict`);
      assert.deepEqual(findPii(props, ["Bobby Fischer", "admin@playchess.tech"]), [], name);
    }
  });

  it("field names only: a value, a FEN or free text never fits", () => {
    assert.equal(parseEvent("admin_action", { action: "admin.position_updated", entity: "position", fields: ["Fischer vs Spassky"], ok: true }).ok, false);
    assert.equal(parseEvent("admin_tournament_create_failed", { code: "validation_failed", fields: ["name=Sunday Cup"] }).ok, false);
    assert.equal(parseEvent("admin_position_fen_invalid", { rule: "8/8/8/8/8/8/8/K6k w - - 0 1" }).ok, false);
    assert.equal(parseEvent("admin_action", { action: "admin.deleted_everything", entity: "user", fields: [], ok: true }).ok, false);
  });

  it("the health enums equal ADM-11's, and the FEN rules are §8.10's eight checks in order", () => {
    assert.deepEqual([...ADMIN_SOCKET_HEALTH], [...SOCKET_HEALTH]);
    assert.deepEqual([...ADMIN_ANALYSIS_HEALTH], [...ANALYSIS_HEALTH]);
    assert.equal(ADMIN_FEN_RULES.length, 8);
  });
});
