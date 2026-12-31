// Security review L2: the sandbox/production guard does not rest on APP_ENV alone (Vercel's own deployment signal and
// the production domain back it up), and polarServerProblems judges a deployment's env for the launch preflight.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BillingConfigError } from "../types";
import { PRODUCTION_ORIGIN } from "../../../public-origin";
import { PRODUCTION_HOSTS, polarServer, polarServerProblems } from "./env";

const PROD_ORIGIN = "https://www.playchess.tech";

describe("polar env guard (L2)", () => {
  // fix-r32: the production site is www.playchess.tech; playchess.tech, shatranj.tech and www.shatranj.tech redirect to it.
  it("PRODUCTION_HOSTS is exactly the production site and the three hosts that redirect to it", () => {
    assert.deepEqual([...PRODUCTION_HOSTS].sort(), ["playchess.tech", "shatranj.tech", "www.playchess.tech", "www.shatranj.tech"]);
    assert.ok(PRODUCTION_HOSTS.has(new URL(PRODUCTION_ORIGIN).hostname), "the production origin's own host is one of them");
  });

  it("a sandbox server is refused when the deployment host is www.playchess.tech (or any other production host)", () => {
    for (const host of ["www.playchess.tech", "playchess.tech", "shatranj.tech", "www.shatranj.tech"]) {
      for (const appEnv of [undefined, "dev", "test"]) {
        const env = { POLAR_SERVER: "sandbox", APP_ENV: appEnv, VERCEL_ENV: "production", VERCEL_PROJECT_PRODUCTION_URL: host };
        assert.throws(() => polarServer(env), BillingConfigError, `${host} ${appEnv}`);
        assert.ok(polarServerProblems(env).some((p) => /APP_ENV=production/.test(p)), `${host} ${appEnv}`);
      }
      // Saying APP_ENV=production does not let the sandbox through either.
      assert.throws(() => polarServer({ POLAR_SERVER: "sandbox", APP_ENV: "production", VERCEL_ENV: "production", VERCEL_PROJECT_PRODUCTION_URL: host }), BillingConfigError, host);
    }
    assert.equal(polarServer({ POLAR_SERVER: "production", APP_ENV: "production", VERCEL_ENV: "production", VERCEL_PROJECT_PRODUCTION_URL: "www.playchess.tech" }), "production");
  });

  it("a production app on a Vercel preview deployment is refused (APP_ENV and VERCEL_ENV disagree)", () => {
    assert.throws(() => polarServer({ POLAR_SERVER: "production", APP_ENV: "production", VERCEL_ENV: "preview" }), BillingConfigError);
    assert.equal(polarServer({ POLAR_SERVER: "production", APP_ENV: "production", VERCEL_ENV: "production" }), "production");
    // Off Vercel (a local production build, the e2e build) VERCEL_ENV is absent: APP_ENV decides as before.
    assert.equal(polarServer({ POLAR_SERVER: "production", APP_ENV: "production" }), "production");
  });

  it("the Vercel production deployment of the production site must be APP_ENV production", () => {
    // The scenario: APP_ENV missing on the prod project, the owner "fixes" the 503 with POLAR_SERVER=sandbox.
    assert.throws(
      () => polarServer({ POLAR_SERVER: "sandbox", VERCEL_ENV: "production", VERCEL_PROJECT_PRODUCTION_URL: "www.playchess.tech" }),
      BillingConfigError,
    );
    assert.throws(() => polarServer({ POLAR_SERVER: "sandbox", APP_ENV: "dev", VERCEL_ENV: "production", VERCEL_PROJECT_PRODUCTION_URL: "playchess.tech" }), BillingConfigError);
    // The dev project's production branch is `dev`: a Vercel production deployment on its own .vercel.app host is fine.
    assert.equal(
      polarServer({
        POLAR_SERVER: "sandbox",
        APP_ENV: "dev",
        VERCEL_ENV: "production",
        VERCEL_PROJECT_PRODUCTION_URL: "replay-chess-dev-example.vercel.app",
        BILLING_RETURN_ORIGIN: "https://replay-chess-dev-example.vercel.app",
      }),
      "sandbox",
    );
  });

  it("POLAR_SERVER=sandbox is refused when BILLING_RETURN_ORIGIN is the production site or a host that redirects to it, whatever APP_ENV says", () => {
    for (const origin of [PROD_ORIGIN, "https://playchess.tech", "https://WWW.PlayChess.tech/pricing", "https://shatranj.tech", "https://www.shatranj.tech"]) {
      assert.throws(() => polarServer({ POLAR_SERVER: "sandbox", APP_ENV: "dev", BILLING_RETURN_ORIGIN: origin }), BillingConfigError, origin);
      assert.throws(() => polarServer({ POLAR_SERVER: "sandbox", APP_ENV: "test", BILLING_RETURN_ORIGIN: origin }), BillingConfigError, origin);
    }
    assert.equal(polarServer({ POLAR_SERVER: "sandbox", APP_ENV: "dev", BILLING_RETURN_ORIGIN: "http://localhost:3000" }), "sandbox");
    assert.equal(polarServer({ POLAR_SERVER: "production", APP_ENV: "production", BILLING_RETURN_ORIGIN: PROD_ORIGIN }), "production");
  });

  it("polarServerProblems lists every problem without throwing (the preflight's judgement)", () => {
    assert.deepEqual(polarServerProblems({ POLAR_SERVER: "production", APP_ENV: "production", VERCEL_ENV: "production", BILLING_RETURN_ORIGIN: PROD_ORIGIN }), []);
    const bad = polarServerProblems({ POLAR_SERVER: "sandbox", VERCEL_ENV: "production", BILLING_RETURN_ORIGIN: PROD_ORIGIN });
    assert.equal(bad.length, 2, bad.join("; "));
    assert.ok(bad.some((p) => /APP_ENV=production/.test(p)));
    assert.ok(bad.some((p) => /sandbox/.test(p)));
    assert.equal(polarServerProblems({}).length, 1);
  });
});
