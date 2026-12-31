// fix-r27 (audit item 7): `email.send{template,outcome,code}` and `email.send_ms{outcome}` around the email transport.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DryRunTransport,
  ResendTransport,
  emailSendOutcome,
  emailTemplateAttr,
  instrumentEmailTransport,
  type EmailMessage,
} from "./transport";

const message = (template?: string): EmailMessage => ({
  to: "someone@example.com",
  from: "ReplayChess <hello@playchess.tech>",
  subject: "s",
  html: "<p>h</p>",
  text: "t",
  headers: {},
  idempotencyKey: "email:n1",
  ...(template ? { template } : {}),
});

function recorder() {
  const seen: Array<{ kind: string; name: string; value: number; attributes: Record<string, unknown> }> = [];
  return { seen, metric: (kind: string, name: string, value: number, attributes: Record<string, unknown> = {}) => void seen.push({ kind, name, value, attributes }) };
}

const resend = (respond: () => Promise<Response>) =>
  new ResendTransport({ apiKey: "re_test", fetchImpl: (async () => respond()) as unknown as typeof fetch });

describe("email transport metrics", () => {
  it("a sent email: email.send{ok} and a duration", async () => {
    const r = recorder();
    let t = 100;
    const transport = instrumentEmailTransport(resend(async () => Response.json({ id: "e1" })), r.metric, () => (t += 40));
    const res = await transport.send(message("review_ready"));
    assert.equal(res.ok, true);
    assert.equal(transport.name, "resend");
    assert.deepEqual(r.seen, [
      { kind: "count", name: "email.send", value: 1, attributes: { template: "review_ready", outcome: "ok" } },
      { kind: "distribution", name: "email.send_ms", value: 40, attributes: { outcome: "ok" } },
    ]);
  });

  it("errors carry a coarse code: rate_limited, http_4xx, http_5xx, network, timeout", async () => {
    const cases: Array<[() => Promise<Response>, string]> = [
      [async () => Response.json({ name: "rate_limit_exceeded" }, { status: 429 }), "rate_limited"],
      [async () => Response.json({ name: "validation_error" }, { status: 422 }), "http_4xx"],
      [async () => Response.json({}, { status: 503 }), "http_5xx"],
      [async () => Promise.reject(new TypeError("fetch failed")), "network"],
      [async () => Promise.reject(Object.assign(new Error("timed out"), { name: "TimeoutError" })), "timeout"],
    ];
    for (const [respond, code] of cases) {
      const r = recorder();
      const res = await instrumentEmailTransport(resend(respond), r.metric).send(message("weekly_digest"));
      assert.equal(res.ok, false, code);
      assert.deepEqual(r.seen[0]!.attributes, { template: "weekly_digest", outcome: "error", code }, code);
      assert.deepEqual(r.seen[1]!.attributes, { outcome: "error" }, code);
    }
  });

  it("the dry-run transport is `skipped` and is not timed; the message it records has no template field", async () => {
    const r = recorder();
    const inner = new DryRunTransport();
    const res = await instrumentEmailTransport(inner, r.metric).send(message("account_deleted"));
    assert.equal(res.ok, true);
    assert.deepEqual(r.seen, [{ kind: "count", name: "email.send", value: 1, attributes: { template: "account_deleted", outcome: "skipped" } }]);
    assert.equal("template" in inner.sent[0]!, false);
  });

  it("the template never reaches Resend, and a failing sink never fails a send", async () => {
    let body = "";
    const transport = new ResendTransport({
      apiKey: "re_test",
      fetchImpl: (async (_url: unknown, init?: { body?: unknown }) => ((body = String(init?.body)), Response.json({ id: "e1" }))) as unknown as typeof fetch,
    });
    const res = await instrumentEmailTransport(transport, () => {
      throw new Error("sentry down");
    }).send(message("review_ready"));
    assert.equal(res.ok, true);
    assert.equal(body.includes("review_ready"), false);
    assert.deepEqual(Object.keys(JSON.parse(body) as object).sort(), ["from", "headers", "html", "subject", "text", "to"]);
  });

  it("attributes are a fixed vocabulary", () => {
    assert.equal(emailTemplateAttr("REVIEW_READY"), "review_ready");
    assert.equal(emailTemplateAttr(undefined), "other");
    assert.equal(emailTemplateAttr("Hello <b>someone@example.com</b>"), "other");
    assert.deepEqual(emailSendOutcome({ ok: true, id: "x", record: null }), { outcome: "ok", code: null });
    assert.deepEqual(emailSendOutcome({ ok: false, retryable: true, status: null, error: "AbortError" }), { outcome: "error", code: "timeout" });
  });
});
