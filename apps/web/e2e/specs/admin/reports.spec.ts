// Admin reports (phase-12 plan §12.3 `admin/reports.spec.ts`, §4.15, §7.3 ADM-12/13/14, §11.3 "Admin safety"; no
// board: the kit's PageHeader, Tabs and the admin table):
//   - two player reports written by the product's own report route (SYS-6, P10's `user` branch) against two DB-only
//     players created for this spec (no Clerk user; never pool users 17-24) appear in the Open tab with the note;
//   - Suspend User → "Suspend this member?" → the fresh session passes Clerk's step-up → "Member suspended", the row is
//     inactive (the Clerk ban is recorded by the moderation seam, never sent from a local server); Unsuspend → "Member
//     restored", active again;
//   - Dismiss and Mark Actioned move the rows from Open to the Dismissed and Actioned tabs;
//   - `admin_action` for each write (field names only).
// Data: rc-p12 `replay`; every row this spec creates (players, reports, their audit rows) is deleted afterwards.
import { randomUUID } from "node:crypto";
import { expect, openAdmin, P12, runTag, signInAdmin, test, withE2eDb } from "./_admin";

test.describe.configure({ mode: "serial" });

type Target = { id: string; ref: string; username: string };
const targets: Target[] = [];
const reports: string[] = [];

/** A players row with no Clerk user (a pending sign-in id), made for this spec only. */
async function makeTarget(tag: string, n: number): Promise<Target> {
  return withE2eDb(async (db) => {
    const username = `p12rep_${tag}_${n}`.slice(0, 20);
    const u = await db.user.create({
      data: {
        googleId: `e2e_pending_p12rep_${tag}_${n}`,
        email: `p12rep-${tag}-${n}@test.invalid`,
        name: `Reported Player ${n}`,
        code: `R${tag}${n}`.toUpperCase().slice(0, 12),
        role: "USER",
      },
      select: { id: true, referenceId: true },
    });
    await db.$executeRawUnsafe(`UPDATE users SET username = $1, "usernameKey" = $2 WHERE id = $3::bigint`, username, username.toLowerCase(), u.id.toString());
    return { id: u.id.toString(), ref: u.referenceId, username };
  });
}

const isActive = (t: Target) =>
  withE2eDb(async (db) => (await db.$queryRawUnsafe<{ a: boolean }[]>(`SELECT "isActive" AS a FROM users WHERE id = $1::bigint`, t.id))[0]!.a);

test.afterAll(async () => {
  await withE2eDb(async (db) => {
    const refs = [...reports, ...targets.map((t) => t.ref)];
    if (refs.length) await db.$executeRawUnsafe(`DELETE FROM audit_logs WHERE "targetId" = ANY($1::text[])`, refs);
    if (reports.length) await db.$executeRawUnsafe(`DELETE FROM reports WHERE "referenceId" = ANY($1::text[])`, reports);
    if (targets.length) {
      await db.$executeRawUnsafe(`DELETE FROM reports WHERE "reportedUserId" = ANY($1::bigint[])`, targets.map((t) => t.id));
      await db.$executeRawUnsafe(`DELETE FROM users WHERE id = ANY($1::bigint[])`, targets.map((t) => t.id));
    }
  });
});

test.describe("admin reports", { tag: [P12] }, () => {
  test("open reports, suspend and restore, dismiss and action move rows between tabs", async ({ page, leasePersona, telemetry }) => {
    test.setTimeout(240_000);
    const admin = await signInAdmin(page, leasePersona, "/admin/reports");
    const tag = runTag();
    targets.push(await makeTarget(tag, 1), await makeTarget(tag, 2));

    // Two reports through the players' own route (the admin is a signed-in member too).
    const notes = ["Engine-like accuracy in every game.", "Abusive messages after the game."];
    for (const [i, t] of targets.entries()) {
      const res = await page.request.post("/api/reports", {
        data: { targetType: "user", targetRef: t.ref, reason: i === 0 ? "cheating" : "abuse", note: notes[i] },
        headers: { "idempotency-key": randomUUID() },
      });
      expect(res.status(), await res.text()).toBe(201);
      reports.push(((await res.json()) as { data: { ref: string } }).data.ref);
    }

    await openAdmin(page, "/admin/reports");
    await expect(page.getByRole("tab", { name: "Open" })).toHaveAttribute("aria-selected", "true");
    const table = page.getByTestId("reports-table");
    const r1 = table.locator(`tr[data-key="${reports[0]}"]`);
    const r2 = table.locator(`tr[data-key="${reports[1]}"]`);
    await expect(r1).toContainText(targets[0]!.username);
    await expect(r1).toContainText("Cheating");
    await expect(r2).toContainText("Abuse");

    // The panel: full note; Suspend → confirm → suspended; Unsuspend → restored.
    await r1.click();
    const panel = page.getByTestId("report-panel");
    await expect(panel.getByTestId("report-note")).toHaveText(notes[0]!);
    await panel.getByRole("button", { name: "Suspend User" }).click();
    const dialog = page.getByTestId("admin-confirm");
    await expect(dialog.getByRole("heading", { name: "Suspend this member?" })).toBeVisible();
    const [suspend] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith(`/api/admin/users/${targets[0]!.ref}/suspend`)),
      dialog.getByRole("button", { name: "Suspend User" }).click(),
    ]);
    expect(suspend.status(), "the fresh session passes Clerk's step-up").toBe(200);
    await expect(page.getByText("Member suspended")).toBeVisible();
    expect(await isActive(targets[0]!)).toBe(false);
    await telemetry.expect("admin_action", { action: "moderation.user_suspended", entity: "user", ok: true }, { source: "server", distinctId: admin.ref });
    await panel.getByRole("button", { name: "Unsuspend" }).click();
    await expect(dialog.getByRole("heading", { name: "Restore this member?" })).toBeVisible();
    await dialog.getByRole("button", { name: "Unsuspend" }).click();
    await expect(page.getByText("Member restored")).toBeVisible();
    await expect.poll(() => isActive(targets[0]!)).toBe(true);

    // Dismiss → the row leaves Open; Mark Actioned on the second.
    await panel.getByRole("button", { name: "Dismiss" }).click();
    await expect(page.getByText("Report dismissed")).toBeVisible();
    await expect(r1).toHaveCount(0);
    await r2.click();
    await panel.getByRole("button", { name: "Mark Actioned" }).click();
    await expect(page.getByText("Report marked as actioned")).toBeVisible();
    await expect(r2).toHaveCount(0);
    const resolved = await telemetry.expect("admin_action", { action: "moderation.report_resolved", entity: "report", ok: true }, { source: "server", distinctId: admin.ref });
    expect(resolved.length).toBeGreaterThanOrEqual(2);
    for (const e of resolved) expect(e.props.fields).toEqual(["status"]);

    // The other tabs.
    await page.getByRole("tab", { name: "Dismissed" }).click();
    await expect(page).toHaveURL(/[?&]status=dismissed/);
    await expect(table.locator(`tr[data-key="${reports[0]}"]`)).toBeVisible();
    await page.getByRole("tab", { name: "Actioned" }).click();
    await expect(table.locator(`tr[data-key="${reports[1]}"]`)).toBeVisible();
    const stored = await withE2eDb((db) =>
      db.$queryRawUnsafe<{ ref: string; status: string; resolver: string | null }[]>(
        `SELECT "referenceId" AS ref, status::text AS status, "resolvedById"::text AS resolver FROM reports WHERE "referenceId" = ANY($1::text[]) ORDER BY "createdAt"`,
        reports,
      ),
    );
    expect(stored.map((s) => [s.status, s.resolver])).toEqual([
      ["DISMISSED", admin.id],
      ["ACTIONED", admin.id],
    ]);
  });
});
