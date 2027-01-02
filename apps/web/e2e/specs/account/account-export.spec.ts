// Settings › Account › Download your data (phase-10 plan §4.12 `exporting`, §5.2 "Export", §7.3 ME-13a/b/c, §8.13,
// §12.5 account-export, §13 WP5 5.2): Request export → "Preparing…" → (≤ 3 min) "Your export is ready" pushed by the
// worker's `export:ready` frame (or the status poll when the socket is down) → Download answers 302 `private,
// no-store` to a presigned URL on the private bucket → the ZIP holds exactly the 8 entries (games.pgn has the member's
// games) → a second request within 24 h is refused 429 with the next allowed date.
// Needs the stack worker (EXPORT_BUILD) with R2_* + R2_PRIVATE_BUCKET pointing at the local S3 fake, for the web too.
// Data: pool user leased to `p10-export` (member, no export yet), rc-p10-dev-pg; the archive is built from its rows.
import { mergeTests } from "@playwright/test";
import { expect, signIn, test as authTest } from "../../fixtures/auth";
import { test as leaseTest } from "../../fixtures/lease";
import { P10, openAccount, zipEntry, zipEntryNames, resetAccountWindows } from "./_account";

const test = mergeTests(authTest, leaseTest);

test.describe.configure({ mode: "serial" });

const ENTRIES = ["games.pgn", "reviews.json", "mistake-bank.json", "training-history.json", "coach.json", "settings.json", "profile.json", "README.txt"];

test.describe("account export", { tag: [P10, "@smoke", "@state:V4SettingsAccount.exporting"] }, () => {
  test("request → preparing → ready → private download with the 8 entries → one per day", async ({ page, leasePersona }) => {
    test.setTimeout(300_000);
    const me = await leasePersona("p10-export");
    await resetAccountWindows(me.email);
    await signIn(page, me.email, "", { landing: "/home" });
    await openAccount(page);

    const request = page.getByTestId("account-export-request");
    await expect(request).toHaveText("Request export");
    await expect(page.getByTestId("account-section")).toContainText("Games as PGN, reviews and settings as JSON");

    // The row's states as the page shows them: the worker can build a small archive before the next look at the page, so
    // "Preparing…" is read from this log (CI run 53246538382: the download link was there within 250 ms of the click).
    await page.evaluate(() => {
      const w = window as unknown as { __exportRow: string[] };
      w.__exportRow = [];
      const read = () => {
        const control = document.querySelector("[data-testid='account-export-request'], [data-testid='account-export-download']");
        const line = `${control?.getAttribute("data-phase")} | ${document.querySelector("[data-testid='account-section']")?.textContent?.includes("We will email a link within an hour.")}`;
        if (w.__exportRow.at(-1) !== line) w.__exportRow.push(line);
      };
      new MutationObserver(read).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["data-phase"] });
    });

    const [posted] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === "/api/me/export" && r.request().method() === "POST"),
      request.click(),
    ]);
    expect(posted.status()).toBe(202);
    expect(posted.request().headers()["idempotency-key"], "the request carries an Idempotency-Key").toBeTruthy();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __exportRow: string[] }).__exportRow), { message: "Preparing…, with the email line", timeout: 15_000 })
      .toContain("busy | true");

    // The worker builds the ZIP; the socket (or the fallback poll) flips the row without a reload.
    const download = page.getByTestId("account-export-download");
    await expect(download).toBeVisible({ timeout: 180_000 });
    await expect(page.getByTestId("account-section")).toContainText(/Your export is ready · Download \(expires \d{1,2} [A-Z][a-z]{2}\)/);

    const res = await page.request.get("/api/me/export/download", { maxRedirects: 0 });
    expect(res.status()).toBe(302);
    const cc = res.headers()["cache-control"] ?? "";
    expect(cc).toContain("no-store");
    expect(cc).toContain("private");
    const location = res.headers().location!;
    expect(location).toMatch(/X-Amz-Signature=/);
    const zip = Buffer.from(await (await fetch(location)).arrayBuffer());
    expect(zipEntryNames(zip).sort()).toEqual([...ENTRIES].sort());
    const pgn = zipEntry(zip, "games.pgn").toString("utf8");
    expect(pgn).toMatch(/\[Event /);
    expect(pgn).toMatch(/\[Site "[^"]*\/review\/c[a-z0-9]+"\]/);
    const profile = JSON.parse(zipEntry(zip, "profile.json").toString("utf8")) as Record<string, unknown>;
    expect(JSON.stringify(profile)).not.toMatch(/token/i);

    // One export a day (counted from the row): the API refuses a second one with the next allowed date.
    const again = await page.request.post("/api/me/export", { headers: { "idempotency-key": `again-${Date.now()}` } });
    expect(again.status()).toBe(429);
    const body = (await again.json()) as { error?: { details?: { reason?: string; nextAllowedAt?: string } } };
    expect(body.error?.details?.reason).toBe("export_daily_limit");
    expect(Date.parse(body.error?.details?.nextAllowedAt ?? "")).toBeGreaterThan(Date.now());

    // A reload keeps the ready state (first paint from the row).
    await openAccount(page);
    await expect(page.getByTestId("account-export-download")).toBeVisible();
  });
});
