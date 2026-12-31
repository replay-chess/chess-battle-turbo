// Security review L3: the payload version is checked even when the `webhook-api-version` header is missing. The rule:
// the header or the envelope's `api_version` must be present and accepted; when both are present they must agree;
// neither → `wrong_version`.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { describe, it } from "node:test";
import type { WebhookVerificationError } from "../types";
import { POLAR_API_VERSION } from "./info";
import { keysOfSecret, verifyPolarWebhook } from "./webhook";

const SECRET = "whsec_" + Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
const NOW = new Date("2026-12-23T12:00:00Z");
const ts = String(Math.floor(NOW.getTime() / 1000));

function signed(body: string, version: string | null): Headers {
  const sig = createHmac("sha256", keysOfSecret(SECRET)[0]!).update(`msg_1.${ts}.${body}`).digest("base64");
  const h = new Headers({ "webhook-id": "msg_1", "webhook-timestamp": ts, "webhook-signature": `v1,${sig}` });
  if (version !== null) h.set("webhook-api-version", version);
  return h;
}

/** An envelope with `api_version` set to `v` (omitted when undefined). */
function body(v?: unknown): string {
  return JSON.stringify({ type: "subscription.active", timestamp: NOW.toISOString(), ...(v === undefined ? {} : { api_version: v }), data: { id: "s" } });
}

function outcome(raw: string, header: string | null): string {
  try {
    verifyPolarWebhook(raw, signed(raw, header), [SECRET], NOW);
    return "ok";
  } catch (e) {
    return (e as WebhookVerificationError).reason;
  }
}

describe("polar webhook version (L3)", () => {
  it("header only, body only, or both agreeing: accepted", () => {
    assert.equal(outcome(body(), POLAR_API_VERSION), "ok", "header only");
    assert.equal(outcome(body(POLAR_API_VERSION), null), "ok", "body only");
    assert.equal(outcome(body("2026-10"), null), "ok", "body only, the previous accepted version");
    assert.equal(outcome(body(POLAR_API_VERSION), POLAR_API_VERSION), "ok", "both, agreeing");
  });

  it("no header and an unaccepted body version: wrong_version", () => {
    assert.equal(outcome(body("2026-04"), null), "wrong_version");
    assert.equal(outcome(body(20270101), null), "wrong_version", "a non-string version is not accepted");
  });

  it("neither present: wrong_version", () => {
    assert.equal(outcome(body(), null), "wrong_version");
  });

  it("both present but disagreeing: wrong_version (even when each is an accepted version)", () => {
    assert.equal(outcome(body("2026-10"), POLAR_API_VERSION), "wrong_version");
    assert.equal(outcome(body(POLAR_API_VERSION), "2026-10"), "wrong_version");
  });

  it("an unaccepted header: wrong_version, whatever the body says", () => {
    assert.equal(outcome(body(POLAR_API_VERSION), "2026-04"), "wrong_version");
    assert.equal(outcome(body(), "2026-04"), "wrong_version");
  });
});
