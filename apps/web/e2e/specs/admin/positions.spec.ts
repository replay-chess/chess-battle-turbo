// Admin positions (phase-12 plan §12.3 `admin/positions.spec.ts`, §4.11, §8.10, §10.1; owner test step 2; board
// V4AdminPositions `default | fen_invalid | saving`):
//   - search "Fischer" → select Byrne vs Fischer; a ninth square on rank 2 → the exact copy under the field
//     (`aria-invalid`), Save disabled, `admin_position_fen_invalid { rule: "rank_squares" }`; fixed → the hint;
//   - edit the blurb → ⌘/Ctrl+S → "Saving…" → toast "Chess position saved successfully"; the public position page shows
//     the new blurb after the tag purge (no redeploy); `admin_action` carries the field NAME only, never the text;
//   - New Position → toast "New draft position created" → a Draft row, selected; give it a title and a FEN, Save;
//     Delete → "Archive this position?" → Archive (the fresh session passes Clerk's step-up) → Archived; the row is
//     ARCHIVED with isActive = false.
// Data: rc-p12 `replay` (P8's catalogue row "D. Byrne vs Fischer", put back afterwards; the draft is deleted after).
import { expect, openAdmin, P12, SAVE_KEYS, signInAdmin, test, uniqueFen, withE2eDb } from "./_admin";

test.describe.configure({ mode: "serial" });

const SLUG = "byrne-fischer-1956";
const BROKEN_RANK_2 = "Not a legal FEN: rank 2 has 9 squares. Each rank needs exactly 8.";

type Row = { ref: string; blurb: string | null; fen: string; status: string; isActive: boolean };
const rowBy = (where: string, value: string) =>
  withE2eDb(async (db) => {
    const rows = await db.$queryRawUnsafe<Row[]>(
      `SELECT "referenceId" AS ref, blurb, fen, status::text AS status, "isActive" FROM chess_positions WHERE ${where} = $1 LIMIT 1`,
      value,
    );
    return rows[0] ?? null;
  });

let original: Row | null = null;
const created: string[] = [];

test.afterAll(async () => {
  await withE2eDb(async (db) => {
    if (original) await db.$executeRawUnsafe(`UPDATE chess_positions SET blurb = $1, fen = $2 WHERE "referenceId" = $3`, original.blurb, original.fen, original.ref);
    for (const ref of created) await db.$executeRawUnsafe(`DELETE FROM chess_positions WHERE "referenceId" = $1`, ref);
  });
});

test.describe("admin positions", { tag: [P12, "@state:V4AdminPositions.default", "@state:V4AdminPositions.fen_invalid", "@state:V4AdminPositions.saving"] }, () => {
  test("a dirty form asks before an in-app link: Cancel stays with the edit, Discard follows the link", async ({ page, leasePersona }) => {
    // plan §4.11 "Dirty form + navigation → 'Discard your changes?'" (verify-1 UI finding 3). Nothing is saved.
    test.setTimeout(180_000);
    const row0 = await rowBy("slug", SLUG);
    expect(row0, "P8's catalogue row").not.toBeNull();
    await signInAdmin(page, leasePersona, `/admin/positions?selected=${row0!.ref}`);
    await openAdmin(page, `/admin/positions?selected=${row0!.ref}`);
    const editor = page.getByTestId("position-editor");
    const blurbBox = editor.getByRole("textbox", { name: "Blurb" });
    await expect(blurbBox).toBeVisible({ timeout: 30_000 });
    const draft = `Unsaved by the admin spec ${Date.now().toString(36)}.`;
    await blurbBox.fill(draft);
    const legends = page.getByRole("navigation", { name: "Admin" }).getByRole("link", { name: "Legends" });
    await legends.click();
    const dialog = page.getByTestId("admin-confirm");
    await expect(dialog).toContainText("Discard your changes?");
    await expect(dialog).toContainText("Your edits to this position have not been saved.");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(/\/admin\/positions/);
    await expect(blurbBox).toHaveValue(draft);
    await legends.click();
    await page.getByTestId("admin-confirm").getByRole("button", { name: "Discard" }).click();
    await expect(page).toHaveURL(/\/admin\/legends(\?|$)/, { timeout: 30_000 });
    expect((await rowBy("slug", SLUG))!.blurb, "nothing was saved").toBe(row0!.blurb);
  });

  test("invalid FEN copy, save with the toast and the public page, new draft, archive", async ({ page, leasePersona, telemetry }) => {
    test.setTimeout(300_000);
    original = await rowBy("slug", SLUG);
    expect(original, "P8's catalogue row").not.toBeNull();
    const admin = await signInAdmin(page, leasePersona, "/admin/positions");
    await openAdmin(page, "/admin/positions");
    const search = page.getByRole("searchbox", { name: "Search positions" });
    await expect(search).toHaveAttribute("placeholder", /^Search [\d,]+ positions$/);

    // Search "Fischer" and select Byrne vs Fischer.
    await search.fill("Fischer");
    const table = page.getByTestId("positions-table");
    const row = table.locator(`tr[data-key="${original!.ref}"]`);
    await expect(row).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("positions-shown")).toHaveText(/^\d+ shown$/);
    await row.click();
    await expect(row).toHaveAttribute("aria-selected", "true");
    await expect(page).toHaveURL(new RegExp(`[?&]selected=${original!.ref}`));
    const editor = page.getByTestId("position-editor");
    await expect(editor.getByTestId("position-status")).toHaveText("Published");
    const fen = editor.getByRole("textbox", { name: "FEN" });
    await expect(fen).toHaveValue(original!.fen);
    await expect(editor.getByText("Black to move · checked with chess.js")).toBeVisible();

    // A ninth square on rank 2: the exact copy, aria-invalid, Save disabled, the rule event.
    const ranks = original!.fen.split(" ")[0]!.split("/");
    const broken = [...ranks.slice(0, 6), `${ranks[6]}P`, ranks[7]].join("/") + original!.fen.slice(original!.fen.indexOf(" "));
    await fen.fill(broken);
    await expect(editor.getByText(BROKEN_RANK_2)).toBeVisible();
    await expect(fen).toHaveAttribute("aria-invalid", "true");
    const save = editor.getByTestId("position-save");
    await expect(save).toBeDisabled();
    await telemetry.expect("admin_position_fen_invalid", { rule: "rank_squares" }, { source: "client" });
    await fen.fill(original!.fen);
    await expect(editor.getByText(BROKEN_RANK_2)).toHaveCount(0);
    await expect(fen).not.toHaveAttribute("aria-invalid", "true");

    // Edit the blurb and save with ⌘/Ctrl+S: Saving… → the toast; the field NAME only in admin_action.
    const blurb = `Edited by the admin spec ${Date.now().toString(36)}.`;
    telemetry.forbid(blurb);
    await editor.getByRole("textbox", { name: "Blurb" }).fill(blurb);
    await expect(editor.getByText(`${blurb.length} / 280`)).toBeVisible();
    await expect(save).toBeEnabled();
    const [patch] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith(`/api/admin/positions/${original!.ref}`) && r.request().method() === "PATCH"),
      editor.getByRole("textbox", { name: "Title" }).focus().then(() => page.keyboard.press(SAVE_KEYS)),
    ]);
    expect(patch.status()).toBe(200);
    expect(patch.request().headers()["if-match"]).toMatch(/^"\d+"$/);
    await expect(page.getByText("Chess position saved successfully")).toBeVisible();
    expect((await rowBy("slug", SLUG))!.blurb).toBe(blurb);
    const events = await telemetry.expect("admin_action", { action: "admin.position_updated", entity: "position", ok: true }, { source: "server", distinctId: admin.ref });
    expect(events.at(-1)!.props.fields).toEqual(["blurb"]);

    // The public position page shows the new blurb (P8's tag purge, no redeploy).
    const visitor = await page.context().browser()!.newPage();
    await expect
      .poll(
        async () => {
          await visitor.goto(`/legends/positions/${SLUG}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
          return visitor.getByText(blurb).count();
        },
        { timeout: 60_000, intervals: [1_000, 2_000, 5_000] },
      )
      .toBeGreaterThan(0);
    await visitor.close();

    // Put the blurb back through the editor (the public page follows again).
    await editor.getByRole("textbox", { name: "Blurb" }).fill(original!.blurb ?? "");
    await save.click();
    await expect(page.getByText("Chess position saved successfully").first()).toBeVisible();
    await expect.poll(async () => (await rowBy("slug", SLUG))!.blurb).toBe(original!.blurb);

    // New Position → a selected Draft row from the start position.
    const [post] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith("/api/admin/positions") && r.request().method() === "POST"),
      page.getByRole("button", { name: "New Position" }).click(),
    ]);
    expect(post.status()).toBe(201);
    const draftRef = ((await post.json()) as { data: { ref: string } }).data.ref;
    created.push(draftRef);
    await expect(page.getByText("New draft position created")).toBeVisible();
    const draftRow = table.locator(`tr[data-key="${draftRef}"]`);
    await expect(draftRow).toHaveAttribute("aria-selected", "true");
    await expect(draftRow).toContainText("Draft");
    await expect(editor.getByTestId("position-status")).toHaveText("Draft");
    await expect(editor.getByText("White to move · checked with chess.js")).toBeVisible();
    const title = `Admin spec draft ${Date.now().toString(36)}`;
    await editor.getByRole("textbox", { name: "Title" }).fill(title);
    await fen.fill(uniqueFen());
    await save.click();
    await expect(page.getByText("Chess position saved successfully").first()).toBeVisible();
    await expect(draftRow).toContainText(title);

    // Delete → the archive confirm → Archive: ARCHIVED and inactive.
    await editor.getByRole("button", { name: "Delete" }).click();
    const dialog = page.getByTestId("admin-confirm");
    await expect(dialog.getByRole("heading", { name: "Archive this position?" })).toBeVisible();
    await expect(dialog).toContainText("It disappears from the public library. Games that used it keep it.");
    const [del] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith(`/api/admin/positions/${draftRef}`) && r.request().method() === "DELETE"),
      dialog.getByRole("button", { name: "Archive" }).click(),
    ]);
    expect(del.status(), "the fresh session passes Clerk's step-up").toBe(204);
    await expect(page.getByText("Position archived")).toBeVisible();
    await expect(editor.getByTestId("position-status")).toHaveText("Archived");
    const archived = await rowBy('"referenceId"', draftRef);
    expect({ status: archived!.status, isActive: archived!.isActive }).toEqual({ status: "ARCHIVED", isActive: false });
    await telemetry.expect("admin_action", { action: "admin.position_archived", entity: "position", ok: true }, { source: "server", distinctId: admin.ref });
  });
});
