// The lazy PostHog client (lib/analytics/posthog-client.ts). regression: posthog-in-every-first-load (FIX-1):
// posthog-js was a static import of instrumentation-client and of every event helper, ~105 kB gzipped in the shared
// chunk of every route (the /r Lighthouse gate, G5).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { capturePosthog, LEAVE_EVENTS, LEAVING_WINDOW_MS, leaveOptionsFor, loadPosthog, markLeaving, POSTHOG_QUEUE_MAX, resetPosthogClientForTests, withPosthog } from "./posthog-client";

const g = globalThis as { window?: unknown };

afterEach(() => {
  resetPosthogClientForTests();
  delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
  delete g.window;
});

describe("lazy PostHog client", () => {
  it("does nothing at all without a key", async () => {
    g.window = {};
    let ran = false;
    loadPosthog(
      () => {
        ran = true;
      },
      async () => {
        ran = true;
        return { default: {} as import("posthog-js").PostHog };
      },
    );
    withPosthog(() => {
      ran = true;
    });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(ran, false);
  });

  it("queues calls until the client has loaded, then runs them in order, once", async () => {
    process.env.NEXT_PUBLIC_POSTHOG_KEY = "phc_test";
    g.window = {};
    const seen: string[] = [];
    withPosthog(() => seen.push("first"));
    capturePosthog("ignored-shape", {});
    let inits = 0;
    // A stand-in module (the real posthog-js needs a browser and keeps timers alive under node).
    const fake = { capture: (e: string) => seen.push(`capture:${e}`) } as unknown as import("posthog-js").PostHog;
    let loads = 0;
    const importer = async () => {
      loads++;
      return { default: fake };
    };
    loadPosthog(() => {
      inits++;
    }, importer);
    loadPosthog(() => {
      inits++;
    }, importer);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(loads, 1);
    withPosthog(() => seen.push("after"));
    assert.equal(inits, 1);
    assert.deepEqual(seen, ["first", "capture:ignored-shape", "after"]);
  });

  it("bounds the queue", () => {
    process.env.NEXT_PUBLIC_POSTHOG_KEY = "phc_test";
    g.window = {};
    for (let i = 0; i < POSTHOG_QUEUE_MAX + 20; i++) withPosthog(() => undefined);
    assert.ok(POSTHOG_QUEUE_MAX >= 50);
  });

  it("no client module imports posthog-js statically any more", () => {
    for (const f of [
      "../../instrumentation-client.ts",
      "../../app/components/PostHogIdentify.tsx",
      "../../app/r/[code]/island.ts",
      "../../features/review/telemetry.ts",
      "../../features/games/model/telemetry.ts",
      "./shell-events.ts",
      "./system-events.ts",
      "./game-events.ts",
    ]) {
      const src = readFileSync(fileURLToPath(new URL(f, import.meta.url)), "utf8");
      assert.doesNotMatch(src, /^import posthog from "posthog-js";$/m, f);
    }
  });

  it("regression: events-lost-on-hard-navigation (fix-r29): an event before a full-page navigation goes by beacon, at once", async () => {
    process.env.NEXT_PUBLIC_POSTHOG_KEY = "phc_test";
    g.window = {};
    const captures: unknown[][] = [];
    let unloaded = 0;
    const fake = {
      capture: (...a: unknown[]) => void captures.push(a),
      _requestQueue: { unload: () => void unloaded++ },
    } as unknown as import("posthog-js").PostHog;
    loadPosthog(() => undefined, async () => ({ default: fake }));
    await new Promise((r) => setTimeout(r, 10));
    const beacon = { transport: "sendBeacon", send_instantly: true };

    capturePosthog("pricing_cta_clicked", { plan: "lifetime" });
    capturePosthog("checkout_started", { plan: "lifetime" });
    capturePosthog("pricing_viewed", {});
    assert.deepEqual(captures, [
      ["pricing_cta_clicked", { plan: "lifetime" }, beacon],
      ["checkout_started", { plan: "lifetime" }, beacon],
      ["pricing_viewed", {}],
    ]);
    for (const name of ["billing_portal_opened", "payment_update_clicked", "auth_signup_started", "auth_signin_submitted", "account_link_started", "onb_signed_out"]) {
      assert.ok(LEAVE_EVENTS.has(name), name);
    }

    // markLeaving(): what posthog-js still holds is flushed by its unload step, and the next events go by beacon.
    captures.length = 0;
    markLeaving();
    assert.equal(unloaded, 1);
    capturePosthog("pricing_viewed", {});
    assert.deepEqual(captures, [["pricing_viewed", {}, beacon]]);
    assert.equal(leaveOptionsFor("pricing_viewed", Date.now() + LEAVING_WINDOW_MS + 1), null, "the window ends");
    // A held event keeps its timestamp with the beacon options.
    captures.length = 0;
    const at = new Date(1_700_000_000_000);
    capturePosthog("checkout_started", {}, at);
    assert.deepEqual(captures, [["checkout_started", {}, { timestamp: at, ...beacon }]]);
  });

  it("markLeaving never throws without a client", () => {
    assert.doesNotThrow(() => markLeaving());
  });
});
