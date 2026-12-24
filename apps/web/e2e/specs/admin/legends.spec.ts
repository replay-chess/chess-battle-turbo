// Admin legends (phase-12 plan §12.3 `admin/legends.spec.ts`, §4.12, §7.3 ADM-6/7/9, §11.3 "Uploads"; owner test
// step 3; board V4AdminLegends `default | saving`):
//   - the list is the whole legend set filtered on the client (no search request while typing);
//   - edit a bio → Save → "Saving…" → toast "Legend saved"; `admin_action { fields: ["bio"] }` carries no text;
//   - Replace Portrait with a 600×600 colour PNG: the preview turns grayscale (the client crops, resizes to 512 px and
//     grayscales before any request), the presigned PUT goes to the local S3 fake for R2 (never real R2); without a
//     licence the editor asks for one ("Pick the portrait's licence.") and nothing is saved; with "Public domain" and a
//     source → toast "Portrait replaced", the row holds a URL under the legend's media prefix with its licence and
//     credit, and the object in the bucket is a JPEG under 2 MB;
//   - a non-square image → "Use a square image at least 512 px wide." with no upload.
// Data: rc-p12 `replay` (P8's legend Bobby Fischer, visible; bio and portrait columns are put back through the API).
import { crc32, deflateSync } from "node:zlib";
import { expect, openAdmin, P12, signInAdmin, test, withE2eDb } from "./_admin";

test.describe.configure({ mode: "serial" });

const NAME = "Bobby Fischer";

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** A real RGB PNG (a colour gradient: a grayscale preview is visible proof of the client's processing). */
function colourPng(w: number, h: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2; // RGB
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = (x * 255) / w;
      raw[o + 1] = (y * 255) / h;
      raw[o + 2] = 200;
    }
  }
  return Buffer.concat([PNG_SIG, chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

type LegendDb = { ref: string; shortDescription: string | null; profilePhotoUrl: string | null; portraitLicence: string | null; portraitSource: string | null; portraitCredit: string | null };
const legendRow = () =>
  withE2eDb(async (db) => {
    const rows = await db.$queryRawUnsafe<LegendDb[]>(
      `SELECT "referenceId" AS ref, "shortDescription", "profilePhotoUrl", "portraitLicence", "portraitSource", "portraitCredit" FROM legends WHERE name = $1`,
      NAME,
    );
    return rows[0] ?? null;
  });

let original: LegendDb | null = null;

test.afterAll(async () => {
  // Backstop when the test stopped before its own API restore.
  if (!original) return;
  await withE2eDb((db) =>
    db.$executeRawUnsafe(
      `UPDATE legends SET "shortDescription" = $1, "profilePhotoUrl" = $2, "portraitLicence" = $3, "portraitSource" = $4, "portraitCredit" = $5 WHERE "referenceId" = $6`,
      original!.shortDescription,
      original!.profilePhotoUrl,
      original!.portraitLicence,
      original!.portraitSource,
      original!.portraitCredit,
      original!.ref,
    ),
  );
});

test.describe("admin legends", { tag: [P12, "@state:V4AdminLegends.default", "@state:V4AdminLegends.saving"] }, () => {
  test("bio edit, portrait upload (grayscale, licence required), wrong image", async ({ page, leasePersona, telemetry }) => {
    test.setTimeout(300_000);
    original = await legendRow();
    expect(original, "P8's legend").not.toBeNull();
    const admin = await signInAdmin(page, leasePersona, "/admin/legends");
    await openAdmin(page, "/admin/legends");

    // Client-side filter: no request while typing.
    const searchRequests: string[] = [];
    page.on("request", (r) => {
      if (new URL(r.url()).pathname.startsWith("/api/admin/legends") && r.method() === "GET") searchRequests.push(r.url());
    });
    const search = page.getByRole("searchbox", { name: "Search legends" });
    await expect(search).toHaveAttribute("placeholder", /^Search \d+ legends$/);
    await search.fill("fisch");
    const table = page.getByTestId("legends-table");
    const row = table.locator(`tr[data-key="${original!.ref}"]`);
    await expect(row).toBeVisible();
    await expect(table.locator("tbody tr")).toHaveCount(1);
    expect(searchRequests, "the legend list is filtered on the client").toEqual([]);
    await row.click();
    await expect(row).toHaveAttribute("aria-selected", "true");
    const editor = page.getByTestId("legend-editor");
    await expect(editor.getByRole("textbox", { name: "Name" })).toHaveValue(NAME);

    // Bio → Save → toast; the field name only in admin_action.
    const bio = `Admin spec bio ${Date.now().toString(36)}: the eleventh World Champion.`;
    telemetry.forbid(bio);
    await editor.getByRole("textbox", { name: "Bio" }).fill(bio);
    await expect(editor.getByText(`${bio.length} / 500`)).toBeVisible();
    const [saved] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith(`/api/admin/legends/${original!.ref}`) && r.request().method() === "PATCH"),
      editor.getByTestId("legend-save").click(),
    ]);
    expect(saved.status()).toBe(200);
    await expect(page.getByText("Legend saved")).toBeVisible();
    expect((await legendRow())!.shortDescription).toBe(bio);
    const ev = await telemetry.expect("admin_action", { action: "admin.legend_updated", entity: "legend", ok: true }, { source: "server", distinctId: admin.ref });
    expect(ev.at(-1)!.props.fields).toEqual(["bio"]);

    // Portrait without a licence: grayscale preview, upload, then the licence error and no save.
    await editor.getByRole("textbox", { name: "Portrait source" }).fill("https://commons.wikimedia.org/wiki/File:Bobby_Fischer_1960_in_Leipzig_in_color.jpg");
    const file = editor.getByTestId("portrait-file");
    const [ticket] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === "/api/admin/uploads"),
      file.setInputFiles({ name: "fischer.png", mimeType: "image/png", buffer: colourPng(600, 600) }),
    ]);
    expect(ticket.status()).toBe(200);
    const t = ((await ticket.json()) as { data: { uploadUrl: string; publicUrl: string; headers: Record<string, string> } }).data;
    expect(new URL(t.uploadUrl).port, "the S3 fake, never real R2").toBe(new URL(process.env.R2_ENDPOINT ?? "http://127.0.0.1:5223").port);
    expect(t.headers["content-type"]).toBe("image/jpeg");
    const preview = editor.getByTestId("legend-portrait");
    await expect(preview).toHaveAttribute("src", /^blob:/);
    const spread = await preview.evaluate(async (img: HTMLImageElement) => {
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let max = 0;
      for (let i = 0; i < d.length; i += 4 * 97) max = Math.max(max, Math.abs(d[i]! - d[i + 1]!), Math.abs(d[i + 1]! - d[i + 2]!));
      return { max, w: c.width, h: c.height };
    });
    expect(spread.w, "512 px wide").toBe(512);
    expect(spread.h, "square").toBe(512);
    expect(spread.max, "grayscale (r = g = b within JPEG rounding)").toBeLessThanOrEqual(3);
    await expect(editor.getByText("Pick the portrait's licence.")).toBeVisible();
    expect((await legendRow())!.profilePhotoUrl, "nothing saved without a licence").toBe(original!.profilePhotoUrl);

    // Pick the licence → Save → "Portrait replaced".
    await editor.getByRole("combobox", { name: "Licence" }).selectOption({ label: "Public domain" });
    const [portrait] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith(`/api/admin/legends/${original!.ref}`) && r.request().method() === "PATCH"),
      editor.getByTestId("legend-save").click(),
    ]);
    expect(portrait.status(), await portrait.text()).toBe(200);
    await expect(page.getByText("Portrait replaced")).toBeVisible();
    const after = (await legendRow())!;
    expect(after.profilePhotoUrl).toBe(t.publicUrl);
    expect(after.profilePhotoUrl).toContain(`/legends/${original!.ref}/`);
    expect(after.portraitLicence).toBe("public_domain");
    expect(after.portraitCredit, "the public credit").toBeTruthy();
    const object = await page.request.get(t.publicUrl);
    expect(object.status()).toBe(200);
    expect(object.headers()["content-type"]).toBe("image/jpeg");
    expect((await object.body()).length).toBeLessThanOrEqual(2_000_000);
    await telemetry.expect("admin_action", { action: "admin.legend_portrait_replaced", entity: "legend", ok: true }, { source: "server", distinctId: admin.ref });

    // A wrong image: the field error, no presign.
    let presigned = 0;
    page.on("request", (r) => {
      if (new URL(r.url()).pathname === "/api/admin/uploads") presigned += 1;
    });
    await file.setInputFiles({ name: "wide.png", mimeType: "image/png", buffer: colourPng(640, 400) });
    await expect(editor.getByTestId("portrait-error")).toHaveText("Use a square image at least 512 px wide.");
    expect(presigned).toBe(0);

    // Put the legend back through the API (the catalogue tags and paths are purged again).
    const list = await page.request.get("/api/admin/legends?limit=100");
    const current = ((await list.json()) as { data: { referenceId: string; version: number }[] }).data.find((r) => r.referenceId === original!.ref)!;
    const restore = await page.request.patch(`/api/admin/legends/${original!.ref}`, {
      data: { bio: original!.shortDescription ?? "", profilePhotoUrl: null, portraitLicence: null, portraitSource: null },
      headers: { "if-match": `"${current.version}"` },
    });
    expect(restore.status(), await restore.text()).toBe(200);
    const back = (await legendRow())!;
    expect({ bio: back.shortDescription, url: back.profilePhotoUrl }).toEqual({ bio: original!.shortDescription, url: original!.profilePhotoUrl });
    original = null;
  });

  test.describe("storage not configured", () => {
    // The stubbed 503 is the point of this test: the console guard's 5xx check reports it instead of failing on it.
    test.use({ consoleGuard: "report" });
    // fix-r16 item 4 (P12 dev tester pass: dev has no R2 token; ADM-9 answered 503 `not_configured` and the editor said
    // "The portrait did not upload. Try again." with the button still on). The 503 is stubbed here (local runs have the
    // S3 fake); the page's own check (portraitUploadsConfigured) disables it before any click on such a deployment.
    test("storage not configured: the server's reason and Replace Portrait turned off", async ({ page, leasePersona }) => {
      test.setTimeout(180_000);
      const ref = (await legendRow())!.ref;
      await signInAdmin(page, leasePersona, "/admin/legends");
      await page.route("**/api/admin/uploads", (r) =>
        r.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "not_configured", message: "Portrait uploads are not available right now." } }) }),
      );
      await openAdmin(page, `/admin/legends?selected=${ref}`);
      const editor = page.getByTestId("legend-editor");
      await expect(editor.getByRole("textbox", { name: "Name" })).toHaveValue(NAME);
      const button = editor.getByRole("button", { name: "Replace Portrait" });
      await expect(button).toBeEnabled();
      await editor.getByTestId("portrait-file").setInputFiles({ name: "p.png", mimeType: "image/png", buffer: colourPng(600, 600) });
      await expect(editor.getByTestId("portrait-error")).toHaveText("Portrait uploads are not available right now.");
      await expect(button).toBeDisabled();
      await expect(editor.getByTestId("portrait-unavailable")).toHaveText("Portrait uploads are not available right now.");
    });
  });
});

