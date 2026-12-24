// The web's one server-side way to PostHog (docs/native/BACKEND-COMPLIANCE.md C1): the senders reach it, the stored
// consent decides, and no other module of the web may open its own PostHog client to send events.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { captureCoachServerEvent } from "@/lib/coach/telemetry.server";
import { captureNotifyServerEvent } from "@/lib/notify/telemetry.server";
import { captureReviewServerEvent, ANONYMOUS_SERVER_DISTINCT_ID } from "@/lib/services/analysis/telemetry";
import { captureBillingServerEvent } from "@/lib/billing/server-events";
import { recordAccountCreated } from "@/lib/auth/account-created";
import { captureWebhookProcessed } from "@/lib/webhooks/record";
import { serverCapturer, setServerCaptureSeams, type ServerEvent } from "./server-capture";

const YES = "cmyesaccount0000000000001";
const NO = "cmnoaccount00000000000001";

let sent: ServerEvent[] = [];
let asked: (readonly string[])[] = [];
let restore: () => void = () => undefined;

beforeEach(() => {
  sent = [];
  asked = [];
  restore = setServerCaptureSeams({
    transport: { capture: (e) => void sent.push(e), flush: async () => undefined },
    allowed: async (refs) => {
      asked.push(refs);
      return new Set(refs.filter((r) => r === YES));
    },
  });
});
afterEach(() => restore());

describe("server events and the stored consent", () => {
  it("what a person does is sent only for an account that allows analytics", async () => {
    for (const ref of [YES, NO]) {
      await captureNotifyServerEvent("notification_clicked", { kind: "MISTAKES_DUE" }, ref);
      await captureCoachServerEvent("coach_refusal", { reason: "engine_in_live_game" } as never, ref);
    }
    assert.ok(sent.length > 0);
    assert.ok(sent.every((e) => e.distinctId === YES), JSON.stringify(sent));
    assert.ok(sent.some((e) => e.event === "notification_clicked"));
  });

  it("a service event of an account without consent loses the reference", async () => {
    await captureBillingServerEvent("trial_started", { plan_interval: "month", source: "onboarding" }, NO);
    await captureWebhookProcessed({ provider: "billing", type: "subscription.active", outcome: "applied", changed: true, lag_ms: 5 }, NO);
    await recordAccountCreated({ userId: 1n, userRef: NO, user: {} });
    assert.deepEqual(sent.map((e) => [e.event, e.distinctId, e.properties.$process_person_profile]), [
      ["trial_started", "system:service", false],
      ["webhook_processed", "system:service", false],
      ["account_created", "system:service", false],
    ]);
    assert.ok(!JSON.stringify(sent).includes(NO));
    await captureBillingServerEvent("trial_started", { plan_interval: "month", source: "onboarding" }, YES);
    assert.equal(sent.at(-1)!.distinctId, YES, "with consent it stays the account's");
  });

  it("an event with no account behind it needs no lookup", async () => {
    await captureReviewServerEvent("share_page_viewed", { referrer_domain: "none", signed_in: false }, ANONYMOUS_SERVER_DISTINCT_ID);
    assert.deepEqual(sent.map((e) => [e.event, e.distinctId]), [["share_page_viewed", ANONYMOUS_SERVER_DISTINCT_ID]]);
    assert.deepEqual(asked, []);
  });

  it("several events of one flush are one lookup; without a key there is no capturer", async () => {
    const c = (await serverCapturer())!;
    for (const [event, distinctId] of [["a", YES], ["b", NO], ["c", YES]] as const) c.capture({ event, distinctId, properties: {} });
    await c.flush();
    assert.deepEqual(sent.map((e) => e.event), ["a", "c"]);
    assert.equal(asked.length, 1);
    await c.flush();
    assert.equal(asked.length, 1, "nothing left to send");
    restore();
    const saved = [process.env.POSTHOG_PROJECT_KEY, process.env.NEXT_PUBLIC_POSTHOG_KEY];
    delete process.env.POSTHOG_PROJECT_KEY;
    delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
    try {
      assert.equal(await serverCapturer(), null);
    } finally {
      if (saved[0] !== undefined) process.env.POSTHOG_PROJECT_KEY = saved[0];
      if (saved[1] !== undefined) process.env.NEXT_PUBLIC_POSTHOG_KEY = saved[1];
    }
  });
});

describe("the source", () => {
  it("only server-capture.ts opens a PostHog client to send events (lib/flags reads flags and sends none)", () => {
    const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
    const users: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, e.name);
        if (e.isDirectory()) {
          if (e.name !== "node_modules" && !e.name.startsWith(".next")) walk(file);
        } else if (/\.(?:ts|tsx|mts|mjs)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) {
          if (/(?:from|import\(|require\()\s*["']posthog-node["']/.test(readFileSync(file, "utf8"))) users.push(path.relative(web, file));
        }
      }
    };
    for (const dir of ["app", "lib", "features", "components", "scripts"]) walk(path.join(web, dir));
    assert.deepEqual(users.sort(), ["lib/analytics/server-capture.ts", "lib/flags/index.ts"]);
    assert.doesNotMatch(readFileSync(path.join(web, "lib/flags/index.ts"), "utf8"), /\.capture\(|sendFeatureFlagEvents:\s*true/);
  });
});
