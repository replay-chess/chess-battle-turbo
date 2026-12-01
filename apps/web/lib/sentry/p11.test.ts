// lib/sentry/p11.ts (phase-11 plan §10.3): the client scrub drops cookies, query secrets and events carrying an email;
// the sampler wrapper zeroes only P11's polled route and keeps the base decision elsewhere.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { P11_UNSAMPLED_PATHS, scrubClientEvent, scrubQueryValues, withP11Sampling } from "./p11";

describe("scrubQueryValues", () => {
  it("redacts the listed parameters and keeps the rest", () => {
    assert.equal(
      scrubQueryValues("https://x.test/sign-in?redirect_url=%2Fhome&tab=2#a"),
      "https://x.test/sign-in?redirect_url=%5Bredacted%5D&tab=2#a",
    );
    assert.equal(scrubQueryValues("/pricing?checkout=success&session_id=cs_123"), "/pricing?checkout=success&session_id=%5Bredacted%5D");
    assert.equal(scrubQueryValues("email=a%40b.co&x=1"), "email=%5Bredacted%5D&x=1");
    assert.equal(scrubQueryValues("/home?tab=2"), "/home?tab=2");
    assert.equal(scrubQueryValues("/no/query"), "/no/query");
    for (const k of ["token", "code"]) assert.ok(!scrubQueryValues(`/x?${k}=secret`).includes("secret"));
  });
});

describe("scrubClientEvent", () => {
  it("drops cookies, scrubs URLs and breadcrumbs", () => {
    const e = scrubClientEvent({
      request: { url: "https://x.test/a?code=123", query_string: "token=abc", cookies: { a: "1" }, headers: { Cookie: "a=1", "User-Agent": "x" } },
      breadcrumbs: [{ data: { url: "/api/x?email=a%40b.co", to: "/reset?code=9", from: "/" } }],
    })!;
    assert.equal(e.request!.cookies, undefined);
    assert.deepEqual(Object.keys(e.request!.headers!), ["User-Agent"]);
    assert.ok(!String(e.request!.url).includes("123"));
    assert.ok(!String(e.request!.query_string).includes("abc"));
    assert.ok(!String(e.breadcrumbs![0]!.data!.url).includes("a%40b.co"));
    assert.ok(!String(e.breadcrumbs![0]!.data!.to).includes("9"));
  });

  it("drops an event whose message or exception carries an email", () => {
    assert.equal(scrubClientEvent({ message: "failed for jane@example.com" }), null);
    assert.equal(scrubClientEvent({ exception: { values: [{ value: "User a.b@c.io not found" }] } }), null);
    assert.notEqual(scrubClientEvent({ message: "plain failure @ 3pm" }), null);
  });
});

describe("withP11Sampling", () => {
  it("0 for the notice poll; the base rate elsewhere", () => {
    const sampler = withP11Sampling(() => 0.42);
    for (const p of P11_UNSAMPLED_PATHS) assert.equal(sampler({ normalizedRequest: { url: `https://x.test${p}?v=1` } }), 0);
    assert.equal(sampler({ name: "GET /api/system/notice" }), 0);
    assert.equal(sampler({ name: "PUT /api/consent" }), 0.42);
    assert.equal(sampler({ name: "GET /home" }), 0.42);
  });
});
