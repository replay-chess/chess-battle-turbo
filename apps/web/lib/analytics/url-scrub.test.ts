// fix-r29: no secret query parameter reaches PostHog or Sentry. regression: polar-session-token-in-current-url (a
// payment return's `customer_session_token=polar_cst_…` was in `$current_url` and the person's `$initial_current_url`).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { redactSecretParams, redactTelemetryString, sentryShareRedaction } from "./share-redaction";
import { allowedQuery, posthogScrubEvent, scrubUrlQuery } from "./url-scrub";

const TOKEN = "polar_cst_Zx81kQpLmN0aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789";
const CHECKOUT = "0c1f6f5e-2b7a-4c3d-9e8f-1a2b3c4d5e6f";
/** The real shape of Polar's return to the onboarding activation page. */
const RETURN = `https://dev.example.test/onboarding/activating?checkout=success&plan=lifetime&checkout_id=${CHECKOUT}&customer_session_token=${TOKEN}`;
const CLEAN = "https://dev.example.test/onboarding/activating?checkout=success&plan=lifetime";

describe("query allow-list (PostHog)", () => {
  it("keeps only allow-listed parameters of the payment return", () => {
    assert.equal(scrubUrlQuery(RETURN), CLEAN);
    assert.equal(scrubUrlQuery(`/checkout/activating?redirect_url=%2Fhome&checkout=success&source=pricing&plan=monthly&checkout_id=${CHECKOUT}`), "/checkout/activating?checkout=success&source=pricing&plan=monthly");
  });

  it("keeps campaign tags and page state, drops everything else", () => {
    assert.equal(scrubUrlQuery("https://x.test/?utm_source=reddit&utm_campaign=launch_1&gclid=abc"), "https://x.test/?utm_source=reddit&utm_campaign=launch_1");
    assert.equal(scrubUrlQuery("/play?tab=friend&tc=5%2B3&pos=opening"), "/play?tab=friend&tc=5%2B3&pos=opening");
    assert.equal(scrubUrlQuery("/sign-in?redirect_url=%2Fonboarding%2Factivating%3Fcustomer_session_token%3Dpolar_cst_x"), "/sign-in");
    assert.equal(scrubUrlQuery("/sign-up?__clerk_ticket=tkt_1&__clerk_status=sign_up#/verify"), "/sign-up#/verify");
    assert.equal(scrubUrlQuery("/cb?code=abc&state=xyz&tab=2#top"), "/cb?tab=2#top");
    assert.equal(scrubUrlQuery("/cb#access_token=abc&token_type=bearer"), "/cb");
    assert.equal(scrubUrlQuery("/home"), "/home");
    assert.equal(scrubUrlQuery("/sign-in#/factor-one"), "/sign-in#/factor-one");
  });

  it("drops an allowed name whose value is not a short plain word or looks like a credential", () => {
    assert.equal(allowedQuery("source=a%40b.co&plan=lifetime"), "plan=lifetime");
    assert.equal(allowedQuery(`source=${TOKEN}&tab=2`), "tab=2");
    assert.equal(allowedQuery("from=why did i lose&tab=%E0%A4%A"), "");
    assert.equal(allowedQuery(`plan=${"x".repeat(65)}`), "");
  });

  it("before_send: every URL property, $set and $set_once", () => {
    const event = {
      event: "$pageview",
      properties: {
        $current_url: RETURN,
        $referrer: RETURN,
        $session_entry_url: RETURN,
        $pathname: "/onboarding/activating",
        $prev_pageview_pathname: "/pricing",
        return_url: RETURN,
        nested: { list: [RETURN] },
        plan: "lifetime",
        n: 3,
      },
      $set: { $current_url: RETURN, $referrer: RETURN },
      $set_once: { $initial_current_url: RETURN, $initial_referrer: RETURN, $initial_pathname: "/onboarding/activating" },
    };
    const out = posthogScrubEvent(event)!;
    assert.equal(out, event, "the same event, changed in place");
    const text = JSON.stringify(out);
    assert.ok(!text.includes("polar_cst_"), "no session token");
    assert.ok(!text.includes(CHECKOUT), "no checkout id");
    assert.ok(!text.includes("customer_session_token"), "not even the name");
    assert.equal(out.properties.$current_url, CLEAN);
    assert.equal(out.properties.$session_entry_url, CLEAN);
    assert.equal(out.properties.nested.list[0], CLEAN);
    assert.equal(out.$set_once.$initial_current_url, CLEAN);
    assert.equal(out.$set_once.$initial_referrer, CLEAN);
    assert.equal(out.$set.$current_url, CLEAN);
    assert.equal(out.properties.$pathname, "/onboarding/activating");
    assert.equal(out.properties.plan, "lifetime");
    assert.equal(out.properties.n, 3);
    assert.equal(posthogScrubEvent(null), null);
  });

  it("still rewrites share codes first", () => {
    const out = posthogScrubEvent({ properties: { $current_url: "https://x.test/r/7kd0cbpz?v=3&x=1" } })!;
    assert.equal(out.properties.$current_url, "https://x.test/r/:code?v=3");
  });
});

describe("secret parameter deny-list (Sentry, and every telemetry string)", () => {
  it("redacts the payment return's token and checkout id", () => {
    const out = redactSecretParams(RETURN);
    assert.equal(out, "https://dev.example.test/onboarding/activating?checkout=success&plan=lifetime&checkout_id=[redacted]&customer_session_token=[redacted]");
    assert.equal(redactTelemetryString(RETURN), out);
  });

  it("covers the named parameters and anything named like a credential, plain or encoded", () => {
    for (const name of ["customer_session_token", "checkout_id", "token", "code", "state", "__clerk_ticket", "__clerk_status", "ticket", "session_id", "signature", "key", "secret", "access_token", "client_secret", "password", "X-Amz-Signature"]) {
      assert.ok(!redactSecretParams(`/x?a=1&${name}=s3cr3tvalue&tab=2`).includes("s3cr3tvalue"), name);
      assert.ok(!redactSecretParams(`/x?${name}=s3cr3tvalue`).includes("s3cr3tvalue"), name);
      assert.ok(!redactSecretParams(`/sign-in?redirect_url=%2Fa%3F${name}%3Ds3cr3tvalue%26tab%3D2`).includes("s3cr3tvalue"), `${name} encoded`);
      assert.ok(!redactSecretParams(`/sign-in?redirect_url=%252Fa%253F${name}%253Ds3cr3tvalue`).includes("s3cr3tvalue"), `${name} encoded twice`);
    }
    assert.ok(!redactTelemetryString("/x?email=a%40b.co").includes("a%40b.co"));
    assert.equal(redactSecretParams("/x?a=1&keyboard=on&status=ok&tab=2"), "/x?a=1&keyboard=on&status=ok&tab=2", "other names are kept");
    assert.equal(redactSecretParams("no query here"), "no query here");
  });

  it("Sentry browser hooks: request URL, transaction spans, breadcrumbs", () => {
    const e = sentryShareRedaction.beforeSend({ request: { url: RETURN }, tags: { url: RETURN } });
    assert.ok(!JSON.stringify(e).includes("polar_cst_"));
    const t = sentryShareRedaction.beforeSendTransaction({ transaction: "/onboarding/activating", spans: [{ description: `GET ${RETURN}`, data: { "http.query": `?checkout=success&customer_session_token=${TOKEN}` } }] });
    assert.ok(!JSON.stringify(t).includes("polar_cst_"));
    const b = sentryShareRedaction.beforeBreadcrumb({ category: "navigation", data: { from: "/pricing", to: RETURN.replace("https://dev.example.test", "") } });
    assert.ok(!JSON.stringify(b).includes("polar_cst_"));
    assert.ok(!JSON.stringify(b).includes(CHECKOUT));
  });
});
