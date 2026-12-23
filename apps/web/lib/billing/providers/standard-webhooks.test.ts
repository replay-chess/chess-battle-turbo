import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MAX_WEBHOOK_BODY_BYTES,
  readStandardHeaders,
  signStandardWebhook,
  v1Signatures,
  verifyStandardWebhook,
  whsecKey,
} from "./standard-webhooks";

// The published vector of the Standard Webhooks reference libraries (javascript `sign function works`, python
// `test_sign_function`): github.com/standard-webhooks/standard-webhooks libraries/*/tests.
const VECTOR = {
  secret: "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", // gitleaks:allow (the public Standard Webhooks test vector)
  id: "msg_p5jXN8AQM9LWM0D4loKWxJek",
  ts: "1614265330",
  body: '{"test": 2432232314}',
  signature: "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
};
const NOW = 1614265330;
const key = whsecKey(VECTOR.secret);
const hdr = (signature: string, id = VECTOR.id, timestamp = VECTOR.ts) => ({ id, timestamp, signature });

describe("Standard Webhooks", () => {
  it("signs the published test vector exactly", () => {
    assert.equal(`v1,${signStandardWebhook(key, VECTOR.id, VECTOR.ts, VECTOR.body)}`, VECTOR.signature);
  });

  it("accepts the vector, and refuses a changed body, id, timestamp or key", () => {
    assert.equal(verifyStandardWebhook(VECTOR.body, hdr(VECTOR.signature), [key], NOW), null);
    assert.equal(verifyStandardWebhook(VECTOR.body.replace("2", "3"), hdr(VECTOR.signature), [key], NOW), "bad_signature");
    assert.equal(verifyStandardWebhook(VECTOR.body, hdr(VECTOR.signature, "msg_other"), [key], NOW), "bad_signature");
    assert.equal(verifyStandardWebhook(VECTOR.body, hdr(VECTOR.signature, VECTOR.id, String(NOW + 1)), [key], NOW), "bad_signature");
    assert.equal(verifyStandardWebhook(VECTOR.body, hdr(VECTOR.signature), [whsecKey("whsec_" + Buffer.from("other-secret-bytes").toString("base64"))], NOW), "bad_signature");
  });

  it("enforces the 300 s tolerance in both directions", () => {
    assert.equal(verifyStandardWebhook(VECTOR.body, hdr(VECTOR.signature), [key], NOW + 300), null);
    assert.equal(verifyStandardWebhook(VECTOR.body, hdr(VECTOR.signature), [key], NOW - 300), null);
    assert.equal(verifyStandardWebhook(VECTOR.body, hdr(VECTOR.signature), [key], NOW + 301), "stale_timestamp");
    assert.equal(verifyStandardWebhook(VECTOR.body, hdr(VECTOR.signature), [key], NOW - 301), "stale_timestamp");
    assert.equal(verifyStandardWebhook(VECTOR.body, hdr(VECTOR.signature, VECTOR.id, "not-a-number"), [key], NOW), "stale_timestamp");
  });

  it("accepts any valid v1 signature among several (rotation) and ignores other versions", () => {
    const other = `v1,${Buffer.alloc(32, 7).toString("base64")}`;
    assert.equal(verifyStandardWebhook(VECTOR.body, hdr(`${other} ${VECTOR.signature}`), [key], NOW), null);
    assert.equal(verifyStandardWebhook(VECTOR.body, hdr(VECTOR.signature.replace("v1,", "v2,")), [key], NOW), "bad_signature");
    assert.equal(verifyStandardWebhook(VECTOR.body, hdr("v1a,abc garbage v1,"), [key], NOW), "bad_signature");
    assert.deepEqual(v1Signatures(`v2,${"A".repeat(44)} ${VECTOR.signature}`).length, 1);
  });

  it("accepts a delivery signed with either of two secrets (current and previous)", () => {
    const previous = whsecKey("whsec_" + Buffer.from("the-previous-secret-32-bytes!!!!").toString("base64"));
    const sig = `v1,${signStandardWebhook(previous, VECTOR.id, VECTOR.ts, VECTOR.body)}`;
    assert.equal(verifyStandardWebhook(VECTOR.body, hdr(sig), [key, previous], NOW), null);
    assert.equal(verifyStandardWebhook(VECTOR.body, hdr(sig), [key], NOW), "bad_signature");
  });

  it("refuses missing headers and oversize bodies before any HMAC", () => {
    assert.equal(verifyStandardWebhook(VECTOR.body, null, [key], NOW), "missing_headers");
    assert.equal(verifyStandardWebhook("x".repeat(MAX_WEBHOOK_BODY_BYTES + 1), hdr(VECTOR.signature), [key], NOW), "too_large");
    assert.equal(readStandardHeaders(new Headers({ "webhook-id": "a", "webhook-timestamp": "1" })), null);
    assert.deepEqual(readStandardHeaders(new Headers({ "Webhook-Id": "a", "Webhook-Timestamp": "1", "Webhook-Signature": "v1,x" })), {
      id: "a",
      timestamp: "1",
      signature: "v1,x",
    });
  });

  it("whsecKey refuses an empty secret", () => {
    assert.throws(() => whsecKey("whsec_"));
  });
});
