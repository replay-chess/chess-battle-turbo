// P10 telemetry through the sinks (phase-10 plan §12.5 "Telemetry asserted through the sink (X6)", §10.1). Each event
// the plan names is asserted once here or in its flow's spec: `settings_changed` (keys only, never values) and the
// profile events below; `profile_edit_saved {fields}` with the typed bio forbidden in every property; the worker's
// server event `notification_sent {kind, channel, lagSec}` for a push the local push sink accepted;
// `membership_action_clicked` (membership-switch.spec.ts), `push_permission_result` (notifications.spec.ts) and
// `account_delete_completed` (account-delete.spec.ts). The client sink is the page's `window.__rcTelemetry`; the
// server sink is the local PostHog sink the web and the worker send to (`@local-only`: the dev URL has neither).
// Members are pool users leased to P10 personas (local Postgres rows written by the persona writers).
import { mergeTests } from "@playwright/test";
import { expect, signIn, test as authTest } from "../../fixtures/auth";
import { test as leaseTest } from "../../fixtures/lease";
import { test as telemetryTest } from "../../fixtures/telemetry";
import { createPushSink, resetPushWindow, sinkMessages } from "./_notify";
import { openProfile, userRowByEmail } from "./_profile";
import { openSettings, P10 } from "./_settings";

const test = mergeTests(authTest, leaseTest, telemetryTest);

test.describe("account telemetry", { tag: [P10, "@local-only"] }, () => {
  // Leased personas are shared with the other account specs: one writer at a time (CT X4, e2e/fixtures/lease.ts).
  test.describe.configure({ mode: "serial" });
  test("settings_changed carries the section and the leaf keys, never the chosen values", async ({ page, leasePersona, telemetry }) => {
    test.setTimeout(180_000);
    const me = await leasePersona("p10-profile");
    await signIn(page, me.email, "", { landing: "/settings/board" });
    await openSettings(page, "/settings/board");
    const target = (await page.locator("html").getAttribute("data-board-theme")) === "walnut" ? "sage" : "walnut";
    telemetry.forbid(target);
    await page.getByTestId(`board-theme-${target}`).click();
    await expect(page.getByTestId("settings-save-pill")).toHaveAttribute("data-state", "saved", { timeout: 15_000 });
    const [ev] = await telemetry.expect("settings_changed", { section: "board" }, { source: "client", count: 1 });
    expect(ev!.props.keys).toEqual(["theme"]);
    expect(Object.keys(ev!.props).sort()).toEqual(["keys", "section"]);
  });

  test("profile: viewed, tab changed, stats viewed; profile edit opened and saved with field names only", async ({ page, leasePersona, telemetry }) => {
    test.setTimeout(180_000);
    const me = await leasePersona("p10-profile");
    const row = await userRowByEmail(me.email);
    expect(row?.username, "the persona has a handle").toBeTruthy();
    await signIn(page, me.email, "", { landing: "/settings" });
    await openProfile(page, row!.username!);
    await telemetry.expect("profile_viewed", { mode: "own", tab: "overview" }, { source: "client", count: 1 });
    await page.getByTestId("profile-tab-stats").click();
    await telemetry.expect("profile_tab_changed", { tab: "stats", mode: "own" }, { source: "client", count: 1 });
    await expect(page.getByTestId("profile-stats-body")).toBeVisible({ timeout: 30_000 });
    const [stats] = await telemetry.expect("profile_stats_viewed", { own: true }, { source: "client", count: 1 });
    expect(typeof stats!.props.enough).toBe("boolean");

    const bio = `Rook lifts on ${["Tuesdays", "Thursdays", "Sundays"][Date.now() % 3]}, endgames slow.`;
    telemetry.forbid(bio);
    await page.goto("/profile/edit", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("profile-edit")).toBeVisible({ timeout: 60_000 });
    await telemetry.expect("profile_edit_opened", { fields: [] }, { source: "client", count: 1 });
    await page.getByTestId("profile-edit-bio").fill(bio);
    const saved = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/me/profile" && r.request().method() === "PATCH");
    await page.getByTestId("profile-edit-save").click();
    expect((await saved).status()).toBe(200);
    await telemetry.expect("profile_edit_saved", { fields: ["bio"] }, { source: "client", count: 1 });
  });

  test("notification_sent: the worker reports the push the sink accepted, as the member, with its lag", async ({ page, leasePersona, telemetry }) => {
    test.setTimeout(180_000);
    const me = await leasePersona("p10-notify");
    await resetPushWindow(me.email);
    const row = await userRowByEmail(me.email);
    await signIn(page, me.email, "", { landing: "/settings/notifications" });
    const sink = await createPushSink(page.request);
    const sent = await page.request.post(`/api/me/push-subscriptions/${sink.id}/test`);
    expect(sent.status(), await sent.text()).toBe(202);
    await expect.poll(async () => (await sinkMessages(page.request, sink.token)).length, { timeout: 60_000 }).toBe(1);
    const [ev] = await telemetry.expect("notification_sent", { kind: "TEST", channel: "push" }, { source: "server", distinctId: row!.ref, count: 1, timeout: 30_000 });
    expect(ev!.props.lagSec as number).toBeLessThanOrEqual(60);
    const failed = (await telemetry.events("server")).filter((e) => e.event === "notification_failed" && e.distinctId === row!.ref);
    expect(failed).toEqual([]);
  });

  // verify-1 M5: the §10.1 client events that were registered but never sent.
  test("profile: See it as others do, a game opened from Overview, a typed player search; quiet hours toggled", async ({ page, leasePersona, telemetry }) => {
    test.setTimeout(180_000);
    const me = await leasePersona("p10-profile");
    const row = await userRowByEmail(me.email);
    await signIn(page, me.email, "", { landing: "/settings" });
    await openProfile(page, row!.username!);
    await page.getByTestId("profile-menu").click();
    await page.getByTestId("profile-menu-as-public").click();
    await telemetry.expect("profile_view_as_public_clicked", {}, { source: "client", count: 1 });

    await openProfile(page, row!.username!);
    const first = page.getByTestId("profile-game-row").first();
    await expect(first).toBeVisible({ timeout: 30_000 });
    const status = await first.getAttribute("data-status");
    await first.click();
    await page.waitForURL(/\/review\//, { timeout: 60_000 });
    const [opened] = await telemetry.expect("profile_game_opened", { target: "review" }, { source: "client", count: 1 });
    expect(opened!.props.reviewStatus).toBe(status);

    // Another persona's prefix: the viewer is never their own suggestion (verify-2 UI N16).
    const typed = "p10";
    await page.goto(`/@zz_nobody_${Date.now() % 100_000}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("profile-not-found")).toBeVisible({ timeout: 60_000 });
    await page.getByTestId("profile-not-found-search").fill(typed);
    await expect(page.getByTestId("profile-suggestion").first()).toBeVisible({ timeout: 30_000 });
    const [search] = await telemetry.expect("player_search_used", {}, { source: "client", count: 1 });
    expect(search!.props.results as number).toBeGreaterThanOrEqual(1);
    expect(Object.keys(search!.props), "a count only, never the query").toEqual(["results"]);

    await openSettings(page, "/settings/notifications");
    const quiet = page.getByTestId("quiet-hours");
    const was = (await quiet.getAttribute("aria-checked")) === "true";
    await quiet.click();
    await telemetry.expect("quiet_hours_toggled", { on: !was }, { source: "client", count: 1 });
    await quiet.click();
    await expect(page.getByTestId("settings-save-pill")).toHaveAttribute("data-state", "saved", { timeout: 15_000 });
  });
});
