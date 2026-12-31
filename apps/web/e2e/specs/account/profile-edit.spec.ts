// Profile edit (phase-10 plan §4.4, §5.2 "Profile edit", §8.16, §12.5 profile-edit, §13 WP1 1.4): display-name length and
// character messages, a bio with a link, a 4 MB PNG → upload_error, a HEIC file → "Use a PNG or JPG.", a 300 KB PNG →
// progress → dirty → ⌘/Ctrl+S → toast; a second tab on the member's profile gets the new avatar through
// `profile:updated` within seconds; Use initials → initials again. The upload goes to the local S3-compatible fake
// (presign headers enforced, as R2 does); never real R2.
// Needs the web server started with R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET, R2_ENDPOINT and
// NEXT_PUBLIC_MEDIA_URL pointing at the fake (playwright.config's s3-fake web server, or `pw.sh … R2_ENDPOINT=…`): this
// spec starts the fake itself when nothing answers on R2_ENDPOINT.
// Data: pool user leased to `p10-profile` (display name, no avatar), Postgres rc-p10-dev-pg.
import { mergeTests } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";
import { startS3Fake, type S3Fake } from "../../../test/helpers/s3-fake";
import { expect, signIn, test as authTest } from "../../fixtures/auth";
import { test as leaseTest } from "../../fixtures/lease";
import { openProfile, P10, personaHandle, userRowByEmail } from "./_profile";
import { withE2eDb } from "../../fixtures/db";

const test = mergeTests(authTest, leaseTest);

test.describe.configure({ mode: "serial" });

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** A real, decodable RGB PNG of `side`² noise pixels (noise does not compress: ≈ 3·side² bytes). */
function png(side: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(side, 0);
  ihdr.writeUInt32BE(side, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const raw = Buffer.alloc((side * 3 + 1) * side);
  const noise = randomBytes(side * side * 3);
  for (let y = 0; y < side; y++) noise.copy(raw, y * (side * 3 + 1) + 1, y * side * 3, (y + 1) * side * 3);
  return Buffer.concat([PNG_SIG, chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 0 })), chunk("IEND", Buffer.alloc(0))]);
}

let fake: S3Fake | null = null;

test.beforeAll(async () => {
  const endpoint = process.env.R2_ENDPOINT;
  expect(endpoint, "R2_ENDPOINT (the local S3 fake) must be set for the web server").toBeTruthy();
  const up = await fetch(endpoint!, { method: "HEAD" }).then(() => true, () => false);
  if (!up) {
    fake = await startS3Fake(
      { accessKeyId: process.env.R2_ACCESS_KEY_ID!, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY! },
      Number(new URL(endpoint!).port),
    );
  }
});

test.afterAll(async () => {
  await fake?.close();
});

test.describe("profile edit", { tag: [P10, "@state:V4ProfileEdit.default", "@state:V4ProfileEdit.dirty", "@state:V4ProfileEdit.upload_error"] }, () => {
  test("field rules, upload errors, upload → save → other tab, initials", async ({ page, browser, leasePersona }) => {
    test.setTimeout(240_000);
    const me = await leasePersona("p10-profile");
    const u = personaHandle("p10a", me.pool);
    const row = (await userRowByEmail(me.email))!;
    await signIn(page, me.email, "", { landing: "/home" });

    // A second tab (another context of the same member) on the profile page.
    const other = await browser.newContext();
    const tab2 = await other.newPage();
    await signIn(tab2, me.email, "", { landing: "/home" });
    await openProfile(tab2, u);
    const tab2Avatar = tab2.getByTestId("profile-header").locator(".pf-av-lg img");
    await expect(tab2Avatar).toHaveCount(0);

    await page.goto("/profile/edit", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("profile-edit")).toBeVisible({ timeout: 60_000 });
    const save = page.getByTestId("profile-edit-save");
    await expect(save).toBeDisabled();

    // Display name: too short, bad characters; bio with a link.
    const name = page.getByTestId("profile-edit-name");
    await name.fill("Al");
    await expect(page.getByText("Use at least 3 characters.")).toBeVisible();
    await name.fill("Owl <script>");
    await expect(page.getByText("Letters, numbers, spaces, dots and dashes only.")).toBeVisible();
    await expect(save).toBeDisabled();
    await name.fill("Patient Owl");
    await page.getByTestId("profile-edit-bio").fill("Find me at https://example.com");
    await expect(page.getByText("No links in your bio.")).toBeVisible();
    await page.getByTestId("profile-edit-bio").fill("Slow openings, sharp endgames.");
    await expect(page.getByText("No links in your bio.")).toBeHidden();

    // Uploads: 4 MB → too large; HEIC → wrong type; neither reaches the presign.
    const file = page.getByTestId("profile-edit-file");
    const note = page.getByTestId("profile-edit-upload-note");
    await file.setInputFiles({ name: "big.png", mimeType: "image/png", buffer: png(1200) });
    await expect(note).toHaveText(/That file is 4(\.\d)? MB\. Use a PNG or JPG under 2 MB\./);
    await expect(page.getByTestId("profile-edit")).toHaveAttribute("data-state", "upload_error");
    await file.setInputFiles({ name: "photo.heic", mimeType: "image/heic", buffer: randomBytes(50_000) });
    await expect(note).toHaveText("Use a PNG or JPG.");

    // 300 KB PNG → presign (ME-8) → PUT to the fake with progress → dirty.
    const [presign] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === "/api/me/avatar/upload-url"),
      file.setInputFiles({ name: "me.png", mimeType: "image/png", buffer: png(316) }),
    ]);
    expect(presign.status()).toBe(200);
    await expect(note).toHaveText("PNG or JPG, square works best, up to 2 MB.", { timeout: 30_000 });
    await expect(page.getByTestId("profile-edit")).toHaveAttribute("data-state", "dirty");

    // ⌘/Ctrl+S saves → toast; the other tab's header shows the new avatar (profile:updated → refresh).
    const [patched] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === "/api/me/profile" && r.request().method() === "PATCH"),
      page.keyboard.press(process.platform === "darwin" ? "Meta+s" : "Control+s"),
    ]);
    expect(patched.status()).toBe(200);
    await expect(page.getByText("Profile saved")).toBeVisible();
    const stored = await withE2eDb((db) =>
      db.$queryRawUnsafe<{ displayName: string; bio: string | null; avatarKey: string | null; avatarUrl: string | null }[]>(
        `SELECT "displayName", bio, "avatarKey", "avatarUrl" FROM users WHERE id = $1::bigint`, row.id,
      ),
    );
    expect(stored[0]!.displayName).toBe("Patient Owl");
    expect(stored[0]!.bio).toBe("Slow openings, sharp endgames.");
    expect(stored[0]!.avatarKey).toMatch(new RegExp(`^avatars/${row.ref}/[0-9a-f-]{36}\\.(webp|png|jpg)$`));
    await expect(tab2Avatar).toHaveAttribute("src", new RegExp(stored[0]!.avatarKey!.replace(/[.]/g, "\\.")), { timeout: 10_000 });
    await expect(tab2.getByTestId("profile-name")).toHaveText("Patient Owl");

    // Use initials → saved → the avatar is gone everywhere.
    await page.getByTestId("profile-edit-initials").click();
    await page.getByTestId("profile-edit-save").click();
    await expect(page.getByText("Profile saved").first()).toBeVisible();
    await expect(tab2Avatar).toHaveCount(0, { timeout: 10_000 });
    await other.close();
  });
});
