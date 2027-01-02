// Admin tournaments (phase-12 plan §12.3 `admin/tournaments.spec.ts` @smoke, §1.3 owner test steps 4 and 8, §4.13,
// §4.14, §5.7; boards V4AdminTournaments, V4AdminTournamentCreate):
//   - /admin/tournaments/new: Create with the fields emptied → four inline errors with the plan's copy, the note
//     "4 fields need attention.", the focus on Name, `admin_tournament_create_failed { code: "validation_failed" }`;
//   - filled in (start in 12 minutes, 5+3, 30 min, max 8, two positions from the picker, Invite link only) → Create
//     (ADM-8b with an Idempotency-Key) → "Created. It is in the Upcoming tab now." + "Published." → the row in the
//     database is exactly what the form said → Open Lobby lands on /t/<slug>;
//   - the row appears in the list (Lobby, "0 / 8", "Blitz 5+3") → ⋯ → Edit before the start → Save Changes → the
//     database has the new name and cap; `admin_action tournament.updated` names the fields only;
//   - the admin joins through the product's join route, then ⋯ → Cancel: the reason is required, the fresh session passes
//     Clerk's step-up (the server's reverification check; nothing calls Clerk's API), → "Tournament cancelled", the row
//     and the database say CANCELLED with the reason;
//   - owner test step 8's admin half: a public arena made through ADM-8b (a second call with the same key replays the
//     first answer), Start Now with one player → "At least 2 players must join before you start."; member A joins in a
//     second browser; Start Now → LIVE; the edit page is the read-only summary; ⋯ → End Now → the arena's end is now;
//   - `/admin/tournaments/create` redirects to `/new` while `admin-v3` is on; a create that fails in transit shows
//     "Failed to create tournament. Nothing was published." with Try Again, and nothing was written;
//   - layout: the list, the form (default and validation) and the edit form at 9 sizes (desktop 1440 at 80/100/125/150 %,
//     1280, iPad landscape and portrait, iPhone, Android): no sideways scroll, lock mode on desktop and landscape,
//     44 px targets, the small-screen banner; axe light and dark. Screenshots to $E2E_REVIEW_DIR when set.
// Data: rc-p12 `replay` (the P8 catalogue's PUBLISHED positions, the P12 dev seed's tournaments for the list), the leased
// `p12-admin` (local role ADMIN, never a Clerk role), shared member A. Every tournament a test creates is deleted by TH-2.
import AxeBuilder from "@axe-core/playwright";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { APIRequestContext, Page } from "@playwright/test";
import { pendingViewerReads, signIn } from "../../fixtures/auth";
import { letterEmail } from "../../fixtures/users";
import { expect, openAdmin, P12, runTag, signInAdmin, test, withE2eDb, type AdminLogin } from "./_admin";

test.describe.configure({ mode: "serial" });

// WebKit only: a save or a cancel invalidates the admin list (`GET /api/admin/tournaments?limit=…` is refetched), and the
// test's next `openAdmin` is a full load that cuts that refetch. The app catches it (TanStack's query state) and the
// page that asked is gone, but WebKit reports a fetch cut by a navigation as an uncaught "… due to access control
// checks." page error, which failed the test after every step had passed (CI run 53001453692, webkit-iphone, the retry).
// Only this one same-origin read; any other /api path cut or refused still fails the test.
test.use({ allowConsole: [/(?:^|\/)(?:localhost|127\.0\.0\.1)(?::\d+)?\/api\/admin\/tournaments\?limit=\d+ due to access control checks\.?$/] });

const SMOKE = "@smoke";
/** The form once hydrated (TournamentForm sets `data-hydrated`): input typed into the server HTML before that is lost. */
const FORM_READY = '[data-testid="tournament-form"][data-hydrated]';
const COPY = {
  name: "Give the tournament a name.",
  start: "That time has passed. Pick a start at least 10 minutes from now.",
  max: "Between 2 and 64.",
  positions: "Pick at least one position.",
  four: "4 fields need attention.",
  ready: "Ready to publish.",
  created: "Created. It is in the Upcoming tab now.",
  // fix-r16 item 4: an invite-only arena is never listed.
  createdInvite: "Created. It is not listed: share the invite link from its lobby.",
  failed: "Failed to create tournament. Nothing was published.",
};

/** Slugs this test created; TH-2 removes them (and their participants, games and reminders) after each test. */
const made: string[] = [];

async function deleteTournament(request: APIRequestContext, slug: string): Promise<void> {
  const res = await request.delete(`/api/test/tournaments/${encodeURIComponent(slug)}`, { headers: { "x-e2e-token": process.env.E2E_TEST_TOKEN ?? "" } });
  expect(res.status(), `TH-2 removes ${slug}`).toBeLessThan(300);
}

test.afterEach(async ({ request }) => {
  while (made.length) await deleteTournament(request, made.pop()!);
});

type Row = {
  slug: string;
  status: string;
  name: string;
  visibility: string;
  maxParticipants: number | null;
  durationMinutes: number;
  initialTimeSeconds: number;
  incrementSeconds: number;
  startsAt: Date;
  endsAt: Date | null;
  participantCount: number;
  cancelledReason: string | null;
  inviteCode: string | null;
  createdBy: string | null;
  positions: string[];
};

async function tournamentBy(where: "name" | "slug", value: string): Promise<Row | null> {
  return withE2eDb(async (db) => {
    const rows = await db.$queryRawUnsafe<Row[]>(
      `SELECT t.slug, t.status::text AS status, t.name, t.visibility::text AS visibility, t."maxParticipants", t."durationMinutes",
              t."initialTimeSeconds", t."incrementSeconds", t."scheduledStartAt" AS "startsAt", t."endsAt", t."participantCount",
              t."cancelledReason", t."inviteCode", t."createdByUserId"::text AS "createdBy",
              COALESCE((SELECT array_agg(tp.label ORDER BY tp."order") FROM tournament_positions tp WHERE tp."tournamentId" = t.id), '{}') AS positions
         FROM tournaments t WHERE t.${where === "name" ? "name" : "slug"} = $1 ORDER BY t.id DESC LIMIT 1`,
      value,
    );
    return rows[0] ?? null;
  });
}

async function adminTimeZone(admin: AdminLogin): Promise<string> {
  return withE2eDb(async (db) => {
    const rows = await db.$queryRawUnsafe<{ tz: string | null }[]>(`SELECT "timeZone" AS tz FROM users WHERE id = $1::bigint`, admin.id);
    const tz = rows[0]?.tz;
    try {
      if (tz) new Intl.DateTimeFormat("en-US", { timeZone: tz });
      return tz ?? "UTC";
    } catch {
      return "UTC";
    }
  });
}

/** The `datetime-local` value of `at` on the admin's wall clock (the form reads the Start field in that zone). */
function localValue(at: Date, timeZone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

async function publishedRefs(n: number): Promise<string[]> {
  return withE2eDb(async (db) =>
    (
      await db.$queryRawUnsafe<{ ref: string }[]>(
        `SELECT "referenceId" AS ref FROM chess_positions WHERE status = 'PUBLISHED' AND title IS NOT NULL ORDER BY id LIMIT $1`,
        n,
      )
    ).map((r) => r.ref),
  );
}

/** Picks the first published option whose label contains `text`. */
async function pick(page: Page, search: string, label: RegExp): Promise<void> {
  const box = page.getByRole("combobox", { name: /Positions/ });
  await box.fill(search);
  const option = page.getByRole("option", { name: label }).first();
  await expect(option).toBeVisible({ timeout: 15_000 });
  await option.click();
  await expect(option).toHaveAttribute("aria-selected", "true");
}

function rowOf(page: Page, name: string) {
  return page.getByTestId("tournaments-table").locator("tbody tr").filter({ has: page.getByTestId("tournament-name").getByText(name, { exact: true }) });
}

async function rowAction(page: Page, name: string, item: string): Promise<void> {
  const row = rowOf(page, name);
  await expect(row).toBeVisible({ timeout: 30_000 });
  const trigger = row.getByRole("button", { name: `Actions for ${name}` });
  const menuItem = page.getByRole("menuitem", { name: item, exact: true });
  // The list is server-rendered: a click that lands before hydration does nothing, so open until the menu shows (an
  // open menu is never clicked again, which would close it).
  await expect(async () => {
    if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
    await expect(menuItem).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await menuItem.click();
}

/** Creates an arena through ADM-8b as the signed-in admin; returns the slug (registered for TH-2). */
async function createViaApi(page: Page, body: Record<string, unknown>, key = randomUUID()): Promise<{ slug: string; key: string }> {
  const res = await page.request.post("/api/admin/tournaments", { data: body, headers: { "Idempotency-Key": key } });
  expect(res.status(), await res.text()).toBe(201);
  const slug = ((await res.json()) as { data: { slug: string } }).data.slug;
  made.push(slug);
  return { slug, key };
}

test.describe("admin tournaments", { tag: [P12] }, () => {
  test(
    "create: four errors, created, Open Lobby, the row, edit before the start, cancel",
    {
      tag: [
        SMOKE,
        "@state:V4AdminTournaments.default",
        "@state:V4AdminTournamentCreate.default",
        "@state:V4AdminTournamentCreate.validation",
        "@state:V4AdminTournamentCreate.creating",
        "@state:V4AdminTournamentCreate.created",
      ],
    },
    async ({ page, leasePersona, telemetry }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const admin = await signInAdmin(page, leasePersona, "/admin/tournaments");
    const tz = await adminTimeZone(admin);
    const tag = runTag();
    const name = `E2E Arena ${tag}`;
    telemetry.forbid(name);

    // Step 4: Create with the fields emptied.
    await openAdmin(page, "/admin/tournaments/new");
    await expect(page.getByRole("heading", { level: 1, name: "Create tournament" })).toBeVisible();
    await expect(page.locator(FORM_READY)).toBeVisible({ timeout: 60_000 });
    await page.locator("#tc-start").fill("");
    await page.locator("#tc-max").fill("");
    await page.getByRole("button", { name: "Create Tournament" }).click();
    const form = page.getByTestId("tournament-form");
    for (const copy of [COPY.name, COPY.start, COPY.max, COPY.positions]) await expect(form.getByText(copy, { exact: true })).toBeVisible();
    await expect(page.getByTestId("tournament-form-note")).toHaveText(COPY.four);
    await expect(page.locator("#tc-name")).toBeFocused();
    for (const id of ["#tc-name", "#tc-start", "#tc-max", "#tc-positions"]) await expect(page.locator(id)).toHaveAttribute("aria-invalid", "true");
    await telemetry.expect("admin_tournament_create_failed", { code: "validation_failed", fields: ["name", "startsAt", "maxParticipants", "positionRefs"] });
    expect(await tournamentBy("name", name)).toBeNull();

    // Fill it in: start in 12 minutes, 5+3, 30 min, max 8, two positions, Invite link only.
    const startsAt = new Date(Date.now() + 12 * 60_000);
    await page.locator("#tc-name").fill(name);
    await page.locator("#tc-start").fill(localValue(startsAt, tz));
    await page.getByRole("radiogroup", { name: "Duration" }).getByRole("radio", { name: "30 min" }).click();
    await page.locator("#tc-max").fill("8");
    await pick(page, "Fischer", /Byrne vs Fischer/);
    await pick(page, "Kasparov", /Kasparov vs Topalov/);
    await page.getByRole("radiogroup", { name: "Who can join" }).getByRole("radio", { name: "Invite link only" }).click();
    await expect(page.getByTestId("picked-positions").getByRole("listitem")).toHaveCount(2);
    await expect(page.getByTestId("tournament-form-note")).toHaveText(COPY.ready);
    await expect(page.getByTestId("tournament-preview-name")).toHaveText(name);
    await expect(page.getByTestId("tournament-preview-line")).toHaveText("Blitz 5+3 · 30-minute arena · up to 8 players · 2 positions");

    // `creating`: the real request, held for a moment so the busy button can be read.
    await page.route("**/api/admin/tournaments", async (route) => {
      if (route.request().method() === "POST") await new Promise((r) => setTimeout(r, 800));
      await route.continue();
    });
    const post = page.waitForRequest((r) => r.url().endsWith("/api/admin/tournaments") && r.method() === "POST");
    await page.getByRole("button", { name: "Create Tournament" }).click();
    await expect(page.getByRole("button", { name: "Creating…" })).toHaveAttribute("aria-busy", "true");
    const req = await post;
    expect(req.headers()["idempotency-key"], "ADM-8b carries an Idempotency-Key").toMatch(/^[0-9a-f-]{36}$/);
    await expect(page.getByTestId("tournament-created")).toContainText(COPY.createdInvite);
    await expect(page.getByTestId("tournament-form-note")).toHaveText("Published.");
    await page.unroute("**/api/admin/tournaments");

    const row = await tournamentBy("name", name);
    expect(row, "the tournament row").not.toBeNull();
    made.push(row!.slug);
    expect({
      status: row!.status,
      visibility: row!.visibility,
      max: row!.maxParticipants,
      duration: row!.durationMinutes,
      clock: `${row!.initialTimeSeconds}+${row!.incrementSeconds}`,
      players: row!.participantCount,
      createdBy: row!.createdBy,
      positions: row!.positions,
    }).toEqual({
      status: "LOBBY",
      visibility: "INVITE",
      max: 8,
      duration: 30,
      clock: "300+3",
      players: 0,
      createdBy: admin.id,
      positions: [expect.stringMatching(/Byrne vs Fischer/), expect.stringMatching(/Kasparov vs Topalov/)],
    });
    // The start the admin typed, to the minute, in the admin's zone.
    expect(Math.abs(row!.startsAt.getTime() - Math.floor(startsAt.getTime() / 60_000) * 60_000)).toBeLessThan(1000);
    await telemetry.expect("admin_action", { action: "tournament.created", entity: "tournament", ok: true }, { source: "server", distinctId: admin.ref });

    // Open Lobby → the room. Its reads finish before the spec leaves it: WebKit reports a cut one as a page error
    // ("…/me?c=… due to access control checks."; regression: webkit-lobby-read-cut).
    const room = `/api/tournaments/${row!.slug}`;
    const roomReads = pendingViewerReads(page, { paths: [room, `${room}/me`, `${room}/participants`], swRegistration: false });
    await page.getByRole("link", { name: "Open Lobby" }).click();
    await expect(page).toHaveURL(new RegExp(`/t/${row!.slug}$`), { timeout: 60_000 });
    await expect(page.getByText(name).first()).toBeVisible({ timeout: 60_000 });
    await roomReads.settled();

    // The row appears in the list.
    await openAdmin(page, "/admin/tournaments");
    const listed = rowOf(page, name);
    await expect(listed).toBeVisible({ timeout: 30_000 });
    await expect(listed.getByTestId("tournament-phase")).toHaveText(/lobby/i);
    await expect(listed).toContainText("0 / 8");
    await expect(listed).toContainText("Blitz 5+3");
    await expect(listed.getByRole("link", { name: `Open ${name}` })).toHaveAttribute("href", `/t/${row!.slug}`);

    // Edit before the start.
    await rowAction(page, name, "Edit");
    await expect(page).toHaveURL(new RegExp(`/admin/tournaments/${row!.slug}/edit$`));
    await expect(page.getByRole("heading", { level: 1, name: "Edit tournament" })).toBeVisible({ timeout: 60_000 });
    await expect(page.locator(FORM_READY)).toBeVisible({ timeout: 60_000 });
    await expect(page.locator("#tc-name")).toHaveValue(name);
    const renamed = `${name} II`;
    telemetry.forbid(renamed);
    await page.locator("#tc-name").fill(renamed);
    await page.locator("#tc-max").fill("10");
    await page.getByRole("button", { name: "Save Changes" }).click();
    await expect(page.getByText("Tournament saved")).toBeVisible();
    await expect(page.getByTestId("tournament-form-note")).toHaveText("No changes yet.");
    const edited = await tournamentBy("slug", row!.slug);
    expect({ name: edited!.name, max: edited!.maxParticipants, status: edited!.status }).toEqual({ name: renamed, max: 10, status: "LOBBY" });
    await telemetry.expect("admin_action", { action: "tournament.updated", entity: "tournament", fields: ["name", "maxParticipants"], ok: true }, { source: "server", distinctId: admin.ref });

    // The admin joins through the product's join route (invite code), so the cancel affects a player.
    const join = await page.request.post(`/api/tournaments/${row!.slug}/participants`, { data: { inviteCode: edited!.inviteCode } });
    expect(join.status(), await join.text()).toBe(201);

    // Cancel from the list: a reason is required; the fresh session passes the step-up.
    await openAdmin(page, "/admin/tournaments");
    await rowAction(page, renamed, "Cancel");
    const dialog = page.getByTestId("cancel-tournament-dialog");
    await expect(dialog.getByRole("heading", { name: "Cancel this tournament?" })).toBeVisible();
    await expect(dialog).toContainText("1 player is in");
    await dialog.getByRole("button", { name: "Cancel Tournament" }).click();
    await expect(dialog.getByText("Say why it was cancelled. Players see this.")).toBeVisible();
    await dialog.getByRole("textbox", { name: /Reason/ }).fill("Venue change");
    const cancelRes = page.waitForResponse((r) => r.url().endsWith(`/api/admin/tournaments/${row!.slug}/cancel`) && r.request().method() === "POST");
    await dialog.getByRole("button", { name: "Cancel Tournament" }).click();
    expect((await cancelRes).status(), "the fresh session needs no step-up").toBe(200);
    await expect(page.getByText("Tournament cancelled")).toBeVisible();
    await expect(dialog).toBeHidden();
    await expect(rowOf(page, renamed).getByTestId("tournament-phase")).toHaveText(/cancelled/i, { timeout: 30_000 });
    const cancelled = await tournamentBy("slug", row!.slug);
    expect({ status: cancelled!.status, reason: cancelled!.cancelledReason }).toEqual({ status: "CANCELLED", reason: "Venue change" });
    await telemetry.expect("admin_action", { action: "tournament.cancelled", entity: "tournament", ok: true }, { source: "server", distinctId: admin.ref });
  });

  // fix-r16 item 2 (P12 dev tester pass, shots/3-cancel-dialog.png): on an arena nobody has joined, Cancel Tournament
  // with the reason empty sent nothing and said nothing. The reason is required (ADM-8e `reason` min 1): a visible
  // message, no request; with a reason, the cancel goes through. The same dialog serves the Edit page.
  test("cancel with no players: an empty reason shows the message and sends nothing", async ({ page, leasePersona }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1280, height: 800 });
    await signInAdmin(page, leasePersona, "/admin/tournaments");
    const name = `E2E Empty ${runTag()}`;
    const [ref] = await publishedRefs(1);
    const { slug } = await createViaApi(page, {
      name,
      description: "",
      clock: "3+2",
      durationMinutes: 30,
      startsAt: new Date(Date.now() + 40 * 60_000).toISOString(),
      maxParticipants: 32,
      positionRefs: [ref],
      visibility: "public",
    });
    let posts = 0;
    page.on("request", (r) => {
      if (r.method() === "POST" && r.url().endsWith(`/api/admin/tournaments/${slug}/cancel`)) posts += 1;
    });
    for (const where of ["list", "edit"] as const) {
      if (where === "list") {
        await openAdmin(page, "/admin/tournaments");
        await rowAction(page, name, "Cancel");
      } else {
        await openAdmin(page, `/admin/tournaments/${slug}/edit`);
        await page.getByRole("button", { name: "Cancel Tournament" }).first().click();
      }
      const dialog = page.getByTestId("cancel-tournament-dialog");
      await expect(dialog).toContainText("Nobody has joined");
      await dialog.getByRole("button", { name: "Cancel Tournament" }).click();
      const message = dialog.getByText("Say why it was cancelled. Players see this.");
      await expect(message, `${where}: the reason is required, visibly`).toBeVisible();
      await expect(message).toBeInViewport();
      await expect(dialog.getByRole("textbox", { name: /Reason/ })).toHaveAttribute("aria-invalid", "true");
      await expect(dialog.getByRole("textbox", { name: /Reason/ }), `${where}: focus moves to the field`).toBeFocused();
      expect(posts, `${where}: nothing sent`).toBe(0);
      await dialog.getByRole("button", { name: "Keep It" }).click();
      await expect(dialog).toBeHidden();
    }
    // Still on the edit page: with a reason it goes through.
    await page.getByRole("button", { name: "Cancel Tournament" }).first().click();
    const dialog = page.getByTestId("cancel-tournament-dialog");
    await dialog.getByRole("textbox", { name: /Reason/ }).fill("Nobody joined");
    const res = page.waitForResponse((r) => r.url().endsWith(`/api/admin/tournaments/${slug}/cancel`) && r.request().method() === "POST");
    await dialog.getByRole("button", { name: "Cancel Tournament" }).click();
    expect((await res).status()).toBe(200);
  });

  // fix-r17 F1 (tester re-check c5236adf): on an older session, cancelling an arena that has players answered 403
  // `reverification_required` "Confirm it's you to delete your account.", Clerk's modal offered a password only and the
  // dialog hung on "Cancelling…". The step-up window is shortened to 1 minute by the test cookie (testHooksEnabled
  // only), so the real path runs: our dialog offers the email code (424242 on Clerk dev for +clerk_test addresses);
  // closing it says nothing changed and leaves the cancel dialog usable; confirming cancels.
  test("cancel with a player on an older session: confirm it's you with the email code; closing it changes nothing", async ({ page, browser, leasePersona }) => {
    test.setTimeout(420_000);
    await page.setViewportSize({ width: 1280, height: 800 });
    await signInAdmin(page, leasePersona, "/admin/tournaments");
    const baseURL = test.info().project.use.baseURL!;
    await page.context().addCookies([{ name: "rc-test-stepup-minutes", value: "1", url: baseURL }]);
    const name = `E2E StepUp ${runTag()}`;
    const [ref] = await publishedRefs(1);
    const { slug } = await createViaApi(page, {
      name,
      description: "",
      clock: "3+2",
      durationMinutes: 30,
      startsAt: new Date(Date.now() + 40 * 60_000).toISOString(),
      maxParticipants: 8,
      positionRefs: [ref],
      visibility: "public",
    });
    const ctx = await browser.newContext({ baseURL });
    try {
      const m = await ctx.newPage();
      await signIn(m, letterEmail("E"), "", { landing: "/tournaments" });
      expect((await m.request.post(`/api/tournaments/${slug}/participants`, { data: {} })).status()).toBe(201);
    } finally {
      await ctx.close();
    }
    // Wait until the admin's verification (the sign-in) is older than the 1-minute window: Clerk's `fva` claim counts
    // whole minutes and the session token refreshes about once a minute, so this takes about two minutes.
    // (Read from the session token's `fva` [first-factor age, second-factor age] in minutes; clerk-js on the open admin
    // page refreshes the token. No action is sent until then: a fresh session would really cancel.)
    await openAdmin(page, "/admin/tournaments");
    await expect
      .poll(
        async () => {
          const jwt = (await page.context().cookies()).find((c) => /^__session/.test(c.name))?.value ?? "";
          const claims = JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString() || "{}") as { fva?: number[] };
          return claims.fva?.[0] ?? -1;
        },
        { timeout: 240_000, intervals: [10_000] },
      )
      .toBeGreaterThanOrEqual(2);
    const direct = await page.request.post(`/api/admin/tournaments/${slug}/cancel`, { data: { reason: "x" } });
    expect(direct.status()).toBe(403);
    expect((await direct.json()).error).toMatchObject({ code: "reverification_required", message: "Confirm it's you to cancel this tournament." });

    // Clerk's session arrives only after the dialog is open (an action right after the page loads): the dialog waits for
    // it instead of saying the account cannot confirm (regression: step-up-before-clerk).
    let clerkMayLoad!: () => void;
    const dialogOpen = new Promise<void>((resolve) => (clerkMayLoad = resolve));
    const clerkClient = (url: URL) => url.hostname.endsWith(".clerk.accounts.dev") && url.pathname === "/v1/client";
    await page.route(clerkClient, async (route) => {
      await dialogOpen;
      await route.continue();
    });
    await openAdmin(page, "/admin/tournaments");
    await rowAction(page, name, "Cancel");
    const dialog = page.getByTestId("cancel-tournament-dialog");
    await dialog.getByRole("textbox", { name: /Reason/ }).fill("Step-up check");
    await dialog.getByRole("button", { name: "Cancel Tournament" }).click();
    const stepUp = page.getByTestId("step-up-dialog");
    await expect(stepUp).toContainText("To cancel this tournament, confirm it's you.", { timeout: 30_000 });
    clerkMayLoad();
    await expect(stepUp.getByTestId("step-up-prompt")).toContainText("We sent a 6-digit code to", { timeout: 30_000 });
    // Closing it: nothing changed, said in the cancel dialog, which is usable again.
    await stepUp.getByTestId("step-up-cancel").click();
    await expect(stepUp).toBeHidden();
    await expect(dialog.getByRole("alert")).toHaveText("You didn't confirm it's you, so nothing changed.");
    await expect(dialog.getByRole("button", { name: "Cancel Tournament" })).toBeEnabled();
    expect((await tournamentBy("slug", slug))!.status).toBe("LOBBY");
    // Again, with the code.
    const res = page.waitForResponse((r) => r.url().endsWith(`/api/admin/tournaments/${slug}/cancel`) && r.request().method() === "POST" && r.status() === 200);
    await dialog.getByRole("button", { name: "Cancel Tournament" }).click();
    await expect(stepUp.getByTestId("step-up-prompt")).toContainText("We sent a 6-digit code to", { timeout: 30_000 });
    await stepUp.getByTestId("step-up-input").fill("000000");
    await stepUp.getByTestId("step-up-confirm").click();
    await expect(stepUp).toContainText("That code isn't right.", { timeout: 30_000 });
    await stepUp.getByTestId("step-up-input").fill("424242");
    await stepUp.getByTestId("step-up-confirm").click();
    await res;
    await expect(stepUp).toBeHidden();
    await expect(dialog).toBeHidden();
    await expect.poll(async () => (await tournamentBy("slug", slug))!.status, { timeout: 30_000 }).toBe("CANCELLED");
  });

  test("start now and end now from the list (owner test step 8, the admin's half)", async ({ page, browser, leasePersona }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const admin = await signInAdmin(page, leasePersona, "/admin/tournaments");
    void admin;
    const name = `E2E Live ${runTag()}`;
    const [ref] = await publishedRefs(1);
    const body = {
      name,
      description: "",
      clock: "3+2",
      durationMinutes: 30,
      startsAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      maxParticipants: 4,
      positionRefs: [ref],
      visibility: "public",
    };
    const { slug, key } = await createViaApi(page, body);
    // The same key and body replay the first answer (no second tournament).
    const again = await page.request.post("/api/admin/tournaments", { data: body, headers: { "Idempotency-Key": key } });
    expect(again.status()).toBe(201);
    expect(again.headers()["idempotent-replayed"]).toBe("true");
    expect(((await again.json()) as { data: { slug: string } }).data.slug).toBe(slug);

    // One player: Start Now refuses.
    expect((await page.request.post(`/api/tournaments/${slug}/participants`, { data: {} })).status()).toBe(201);
    await openAdmin(page, "/admin/tournaments");
    await rowAction(page, name, "Start Now");
    await expect(page.getByText("At least 2 players must join before you start.")).toBeVisible();
    expect((await tournamentBy("slug", slug))!.status).toBe("LOBBY");

    // Member A joins in a second browser.
    const memberContext = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    try {
      const member = await memberContext.newPage();
      await signIn(member, letterEmail("A"), "");
      const joined = await member.request.post(`/api/tournaments/${slug}/participants`, { data: {} });
      expect(joined.status(), await joined.text()).toBe(201);
    } finally {
      await memberContext.close();
    }

    // Start Now → LIVE.
    await page.reload({ waitUntil: "domcontentloaded" });
    await rowAction(page, name, "Start Now");
    await expect(page.getByText("The arena is live.")).toBeVisible({ timeout: 30_000 });
    await expect(rowOf(page, name).getByTestId("tournament-phase")).toHaveText(/live/i, { timeout: 30_000 });
    await expect(rowOf(page, name)).toContainText("2 / 4");
    expect((await tournamentBy("slug", slug))!.status).toBe("ACTIVE");

    // After the start the edit page is a read-only summary.
    await openAdmin(page, `/admin/tournaments/${slug}/edit`);
    const summary = page.getByTestId("tournament-summary");
    await expect(summary.getByText("The arena is live, so it can't be edited.")).toBeVisible();
    await expect(summary.getByRole("button", { name: "End Now" })).toBeVisible();
    await expect(page.getByTestId("tournament-form")).toHaveCount(0);

    // ⋯ → End Now from the list. Esc on the confirm returns focus to the row's ⋯ trigger, not <body> (the menu item that
    // opened it is gone by then; verify-1-cycle-2 UI 4, WCAG 2.4.3); then open it again and confirm.
    await openAdmin(page, "/admin/tournaments");
    await rowAction(page, name, "End Now");
    const confirm = page.getByTestId("admin-confirm");
    await expect(confirm.getByRole("heading", { name: "End the arena now?" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(confirm).toHaveCount(0);
    await expect(rowOf(page, name).getByRole("button", { name: `Actions for ${name}` })).toBeFocused();
    await rowAction(page, name, "End Now");
    await expect(confirm.getByRole("heading", { name: "End the arena now?" })).toBeVisible();
    const endedAt = Date.now();
    await confirm.getByRole("button", { name: "End Now" }).click();
    await expect(page.getByText("Ending the arena. Games in progress still count.")).toBeVisible();
    const ended = await tournamentBy("slug", slug);
    expect(ended!.endsAt, "the arena's end moved to now").not.toBeNull();
    expect(ended!.endsAt!.getTime()).toBeLessThanOrEqual(endedAt + 10_000);
    expect(["ACTIVE", "COMPLETED"]).toContain(ended!.status);
    // The row is replaced by the finalized one without a reload (§5.7; verify-2 UI finding 4: it read LIVE until a
    // reload), and End Now is not offered again meanwhile.
    const trigger = rowOf(page, name).getByRole("button", { name: `Actions for ${name}` });
    await trigger.click();
    await expect(page.getByRole("menuitem", { name: "Copy Invite Link", exact: true })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "End Now", exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect.poll(async () => (await tournamentBy("slug", slug))!.status, { timeout: 60_000, message: "the engine finalizes the ended arena" }).toBe("COMPLETED");
    await expect(rowOf(page, name).getByTestId("tournament-phase")).toHaveText(/completed|finished/i, { timeout: 40_000 });
  });

  test("create redirects to new; a create that fails in transit publishes nothing", { tag: ["@state:V4AdminTournamentCreate.error"] }, async ({ page, leasePersona, telemetry }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const admin = await signInAdmin(page, leasePersona, "/admin/tournaments");
    const tz = await adminTimeZone(admin);
    await page.goto("/admin/tournaments/create", { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(/\/admin\/tournaments\/new$/);
    await expect(page.getByRole("heading", { level: 1, name: "Create tournament" })).toBeVisible({ timeout: 60_000 });
    await expect(page.locator(FORM_READY)).toBeVisible({ timeout: 60_000 });

    const name = `E2E Fail ${runTag()}`;
    await page.locator("#tc-name").fill(name);
    await page.locator("#tc-start").fill(localValue(new Date(Date.now() + 30 * 60_000), tz));
    await pick(page, "Fischer", /Byrne vs Fischer/);
    await page.route("**/api/admin/tournaments", (route) => (route.request().method() === "POST" ? route.abort("failed") : route.continue()));
    await page.getByRole("button", { name: "Create Tournament" }).click();
    await expect(page.getByTestId("tournament-create-failed")).toContainText(COPY.failed);
    await expect(page.getByRole("button", { name: "Try Again" })).toBeVisible();
    await telemetry.expect("admin_tournament_create_failed", { code: "network" });
    expect(await tournamentBy("name", name), "nothing was published").toBeNull();
    await page.unroute("**/api/admin/tournaments");
  });
});

// ── Layout and accessibility ─────────────────────────────────────────────────────────────────────────────────────────
type Size = { name: string; width: number; height: number; stacked: boolean };
const SIZES: Size[] = [
  { name: "desktop-1440", width: 1440, height: 900, stacked: false },
  { name: "desktop-1440-zoom80", width: 1800, height: 1125, stacked: false },
  { name: "desktop-1440-zoom125", width: 1152, height: 720, stacked: false },
  { name: "desktop-1440-zoom150", width: 960, height: 600, stacked: false },
  { name: "desktop-1280", width: 1280, height: 800, stacked: false },
  { name: "ipad-landscape", width: 1180, height: 820, stacked: false },
  { name: "ipad-portrait", width: 820, height: 1180, stacked: true },
  { name: "iphone", width: 390, height: 844, stacked: true },
  { name: "android", width: 412, height: 915, stacked: true },
];

async function shot(page: Page, name: string): Promise<void> {
  const body = await page.screenshot({ fullPage: true });
  await test.info().attach(name, { body, contentType: "image/png" });
  const dir = process.env.E2E_REVIEW_DIR;
  if (dir) {
    mkdirSync(dir, { recursive: true });
    await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage: true });
  }
}

/** Controls under 44 px inside the admin shell (inline text links are exempt). */
async function smallTargets(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const sel =
      '[data-testid="admin-shell"] :is(button, [role="radio"], [role="option"], select, input:not([type="hidden"]), textarea, [data-testid="admin-nav"] a, a[class*="inline-flex"])';
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(sel))) {
      const r = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      if (r.width === 0 || r.height === 0 || style.visibility === "hidden" || el.closest('[aria-hidden="true"], .sr-only, [hidden]')) continue;
      if (r.height < 43.5) out.push(`${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 30)}" ${Math.round(r.height)}px`);
    }
    return out;
  });
}

/** Header controls the page title's text runs into (the title's glyphs, measured with a Range, not its squeezed box). */
async function titleOverlaps(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const h1 = document.querySelector<HTMLElement>('[data-testid="admin-shell"] header h1');
    const header = h1?.closest("header");
    if (!h1 || !header) return [];
    const range = document.createRange();
    range.selectNodeContents(h1);
    const t = range.getBoundingClientRect();
    const out: string[] = [];
    for (const el of Array.from(header.querySelectorAll<HTMLElement>("a, button, select"))) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.left < t.right - 0.5 && t.left < r.right - 0.5 && r.top < t.bottom - 0.5 && t.top < r.bottom - 0.5) {
        out.push(`${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 30)}"`);
      }
    }
    return out;
  });
}

/** The LOBBY arenas of the P12 dev seed (packages/db/seed/p12-dev.ts). */
const SEEDED_LOBBIES = ["sunday-fischer-cup-4yp", "invite-only-duel-7cm", "tal-attack-night-bgp"];

/**
 * An editable seeded tournament (LOBBY) for the edit form's layout; null when the seed has none. Only the seed's own:
 * an arena that a spec in another worker has just made starts or is deleted while this one reads it (a 404 instead of
 * the form; P12 step run locally, 2027-01-02).
 */
async function seededLobbySlug(): Promise<string | null> {
  return withE2eDb(async (db) => {
    const rows = await db.$queryRawUnsafe<{ slug: string }[]>(
      `SELECT slug FROM tournaments WHERE slug = ANY($1) AND status = 'LOBBY' AND "scheduledStartAt" > now() + interval '15 minutes' ORDER BY "scheduledStartAt" LIMIT 1`,
      SEEDED_LOBBIES,
    );
    return rows[0]?.slug ?? null;
  });
}

type Screen = { name: string; url: string; ready: string; validation?: boolean };

async function screens(): Promise<Screen[]> {
  const out: Screen[] = [
    { name: "tournaments", url: "/admin/tournaments", ready: '[data-testid="tournaments-table"], [data-testid="tournaments-empty"]' },
    { name: "create", url: "/admin/tournaments/new", ready: FORM_READY },
    { name: "create-validation", url: "/admin/tournaments/new", ready: FORM_READY, validation: true },
  ];
  const slug = await seededLobbySlug();
  if (slug) out.push({ name: "edit", url: `/admin/tournaments/${slug}/edit`, ready: FORM_READY });
  return out;
}

async function openScreen(page: Page, s: Screen): Promise<void> {
  await openAdmin(page, s.url);
  await expect(page.locator(s.ready).first()).toBeVisible({ timeout: 60_000 });
  if (s.validation) {
    await page.locator("#tc-start").fill("");
    await page.locator("#tc-max").fill("");
    await page.getByRole("button", { name: "Create Tournament" }).click();
    await expect(page.getByTestId("tournament-form-note")).toHaveText(COPY.four);
  }
  await page.evaluate(() => document.fonts.ready);
}

test.describe("admin tournaments layout", { tag: [P12] }, () => {
  for (const size of SIZES) {
    test(`${size.name}: one viewport (or stacked), banner, 44 px targets`, async ({ page, leasePersona }) => {
      test.setTimeout(240_000);
      await page.setViewportSize({ width: size.width, height: size.height });
      await signInAdmin(page, leasePersona, "/admin/tournaments");
      for (const s of await screens()) {
        await openScreen(page, s);
        const m = await page.evaluate(() => ({
          sw: document.scrollingElement!.scrollWidth,
          sh: document.scrollingElement!.scrollHeight,
          w: window.innerWidth,
          h: window.innerHeight,
        }));
        expect.soft(m.sw, `${s.name} @ ${size.name}: no sideways scroll`).toBeLessThanOrEqual(m.w);
        if (!size.stacked) expect.soft(m.sh, `${s.name} @ ${size.name}: the page itself never scrolls`).toBeLessThanOrEqual(m.h);
        const banner = page.getByText("Admin works best on a larger screen.");
        if (size.width < 1100) await expect.soft(banner, `${s.name} @ ${size.name}: the small-screen banner`).toBeVisible();
        else await expect.soft(banner, `${s.name} @ ${size.name}: no banner`).toBeHidden();
        expect.soft(await smallTargets(page), `${s.name} @ ${size.name}: touch targets`).toEqual([]);
        expect.soft(await titleOverlaps(page), `${s.name} @ ${size.name}: the title and the header's controls do not overlap`).toEqual([]);
        await shot(page, `tournaments-${s.name}-${size.name}`);
      }
    });
  }

  test("axe: no serious or critical violation, light and dark", async ({ page, leasePersona }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInAdmin(page, leasePersona, "/admin/tournaments");
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      for (const s of await screens()) {
        await openScreen(page, s);
        if (s.name === "create") {
          // The picker's listbox open, as an admin sees it while picking.
          await page.getByRole("combobox", { name: /Positions/ }).focus();
          await expect(page.getByRole("option").first()).toBeVisible({ timeout: 15_000 });
        }
        const res = await new AxeBuilder({ page }).analyze();
        const bad = res.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
        expect.soft(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`), `axe ${s.name} (${scheme})`).toEqual([]);
        if (scheme === "dark") await shot(page, `tournaments-${s.name}-desktop-1440-dark`);
      }
    }
  });
});
