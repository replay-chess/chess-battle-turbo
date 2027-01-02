// Shared helpers of the P12 admin specs (phase-12 plan §12.3 `WEB/e2e/specs/admin/`; interface check D-C, D-D).
//
// The admin is the leased persona `p12-admin`: a pool user (01-08, never 17-24) whose LOCAL users.role is ADMIN; its
// Clerk claim stays `role: USER`, because every admin check reads the database role. No Clerk user is created, changed
// or deleted here, and nothing reaches Clerk's ban/unban (the moderation seam records locally). Every row a spec
// creates (positions, DB-only report targets, reports) is removed by the spec; seed rows it edits are put back.
import { mergeTests, type Page } from "@playwright/test";
import { expect, pendingViewerReads, signIn, test as authTest } from "../../fixtures/auth";
import { withE2eDb } from "../../fixtures/db";
import { test as leaseTest } from "../../fixtures/lease";
import { test as telemetryTest } from "../../fixtures/telemetry";

export const P12 = "@p12";

export const test = mergeTests(authTest, leaseTest, telemetryTest);
export { expect };

export type AdminLogin = { email: string; pool: number; id: string; ref: string; username: string | null };

/** The admin's users row (the e2e database: a loopback Postgres only). */
export function userByEmail(email: string): Promise<{ id: string; ref: string; username: string | null; role: string } | null> {
  return withE2eDb(async (db) => {
    const rows = await db.$queryRawUnsafe<{ id: string; ref: string; username: string | null; role: string }[]>(
      `SELECT id::text AS id, "referenceId" AS ref, username, role::text AS role FROM users WHERE lower(email) = lower($1) LIMIT 1`,
      email,
    );
    return rows[0] ?? null;
  });
}

/** Leases `p12-admin`, checks its LOCAL role is ADMIN, and signs in on `landing`. */
export async function signInAdmin(
  page: Page,
  leasePersona: (name: string, index?: number) => Promise<{ email: string; pool: number }>,
  landing = "/admin",
): Promise<AdminLogin> {
  const me = await leasePersona("p12-admin");
  const row = await userByEmail(me.email);
  expect(row?.role, "p12-admin is a local ADMIN").toBe("ADMIN");
  const reads = pendingViewerReads(page);
  await signIn(page, me.email, "", { landing });
  await healthRead(page, landing);
  // UserSync reads the viewer once Clerk has loaded on `landing`, which on a busy machine is later than the quiet moment
  // signIn waits for: a spec that left the page then cut that read, which WebKit reports as a page error ("…/api/me due
  // to access control checks.", arena.spec; the same report as regression webkit-signin-late-reads).
  await page.waitForFunction(() => (window as unknown as { Clerk?: { loaded?: boolean } }).Clerk?.loaded === true, undefined, { timeout: 15_000 }).catch(() => undefined);
  await reads.settled();
  return { email: me.email, pool: me.pool, id: row!.id, ref: row!.ref, username: row!.username };
}

/** Opens an admin page and waits for the v3 shell. */
export async function openAdmin(page: Page, path: string): Promise<void> {
  await page.goto(path, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await expect(page.getByTestId("admin-shell")).toBeVisible({ timeout: 60_000 });
  await healthRead(page, path);
}

/**
 * The dashboard asks for the servers' health on mount. A spec that leaves it with that read in flight fails the console
 * guard on WebKit ("…/api/admin/health due to access control checks."), as with the sign-in's own reads
 * (fixtures/auth.ts pendingViewerReads; regression: webkit-admin-health-cut).
 */
async function healthRead(page: Page, path: string): Promise<void> {
  if (path !== "/admin") return;
  await expect(page.getByTestId("admin-health")).toHaveAttribute("aria-busy", "false", { timeout: 60_000 });
}

/** ⌘S on macOS, Ctrl+S elsewhere (the editors' save shortcut). */
export const SAVE_KEYS = process.platform === "darwin" ? "Meta+s" : "Control+s";

/** A unique suffix for rows one run creates. */
export function runTag(): string {
  return `${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

/** A FEN no other row holds: a legal king-and-pawn position whose full-move counter is unique to this run. */
export function uniqueFen(): string {
  const move = 100 + (Date.now() % 9_000_000);
  return `4k3/8/8/8/8/8/3P4/4K3 w - - 0 ${move}`;
}

export { withE2eDb };
