// The `debug-reminder` test hook's proof (lib/test-hooks/registry.ts; phase-10 plan §7.11): `?debugReminder=1` adds a
// "+20 min" reminder time only on a non-production app; a production app ignores the parameter. The time is the
// member's local time 20 minutes ahead, rounded up to the minute; a stored debug time stays selectable.
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { describe, it } from "node:test";
import { REMINDER_TIMES } from "@repo/contracts/http/notifications.plain";
import { debugReminderEnabled, debugReminderTime, isProductReminderTime, reminderOptions } from "./debug-reminder";

// The page's guard is lib/billing/products.ts `isNonProdApp` (it starts with `import "server-only"`, which only
// Next.js resolves): stub that import for this process, as products.test.ts does, and load the real guard.
const STUB = "data:text/javascript,export%20%7B%7D";
nodeModule.registerHooks({
  resolve: (specifier, context, next) => (specifier === "server-only" ? { url: STUB, shortCircuit: true } : next(specifier, context)),
});
const { isNonProdApp } = await import("@/lib/billing/products");

describe("debug-reminder hook", () => {
  it("is ignored on a production app", () => {
    assert.equal(debugReminderEnabled("1", isNonProdApp("production", "production")), false);
    assert.equal(debugReminderEnabled("1", isNonProdApp(undefined, "production")), false);
  });
  it("is on for ?debugReminder=1 on dev and test apps only", () => {
    assert.equal(debugReminderEnabled("1", isNonProdApp("dev", "production")), true);
    assert.equal(debugReminderEnabled("1", isNonProdApp("test", "production")), true);
    assert.equal(debugReminderEnabled("0", true), false);
    assert.equal(debugReminderEnabled(undefined, true), false);
    assert.equal(debugReminderEnabled(["1", "1"], true), false);
  });
  it("+20 min in the member's zone, rounded up to the minute", () => {
    assert.equal(debugReminderTime("Asia/Kolkata", new Date("2026-12-02T12:00:00Z")), "17:50");
    assert.equal(debugReminderTime("Asia/Kolkata", new Date("2026-12-02T12:00:01Z")), "17:51");
    assert.equal(debugReminderTime("Europe/London", new Date("2026-12-02T23:50:00Z")), "00:10");
  });
  it("adds the debug option after the product times, and keeps a stored debug time", () => {
    assert.deepEqual(reminderOptions("19:00", null).map((o) => o.value), [...REMINDER_TIMES]);
    const withDebug = reminderOptions("19:00", "17:50");
    assert.deepEqual(withDebug.at(-1), { value: "17:50", label: "+20 min · 17:50" });
    assert.deepEqual(reminderOptions("17:50", null).at(-1), { value: "17:50", label: "17:50" });
    assert.equal(isProductReminderTime("21:30"), true);
    assert.equal(isProductReminderTime("17:50"), false);
  });
});
