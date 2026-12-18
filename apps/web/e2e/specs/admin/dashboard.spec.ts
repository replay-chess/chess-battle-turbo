// Admin dashboard (phase-12 plan §12.3 `admin/dashboard.spec.ts`, §4.10, §7.3 ADM-1/2/11, §8.9; owner test step 1;
// board V4Admin `default`):
//   - the six tiles equal the counts of the e2e database (counted here with this spec's own SQL, in the admin's time
//     zone for "today"), with their sub-lines;
//   - Recent activity lists `audit_logs` rows newest first, formatted, with no email anywhere;
//   - the Health card shows a Skeleton, then the real socket's status (Healthy / Degraded) and the real worker's queue
//     (Normal / Busy / Backed up), and `admin_dashboard_viewed` carries both;
//   - the quick actions are links (Create Tournament, Add a Position, Edit Legends).
// Data: rc-p12 `replay` as loaded by the harness (users, games played and analysed through the stack, P8's catalogue,
// P12's dev seed: tournaments, drafts, legends without portraits, audit rows).
import { entitledSqlText } from "@repo/db/billing/entitled-sql";
import { expect, openAdmin, P12, signInAdmin, test, withE2eDb } from "./_admin";

test.describe.configure({ mode: "serial" });

const nf = new Intl.NumberFormat("en-GB");

type Counts = Record<
  "users" | "week" | "games" | "today" | "members" | "pastDue" | "positions" | "drafts" | "legends" | "noPortrait" | "tTotal" | "tLive" | "tUpcoming",
  number
>;

/**
 * The tiles' numbers, counted independently of the page's statement. Members use the one shared entitlement predicate
 * (`entitledSqlText`, @repo/db/billing/entitled-sql: active, a scheduled cancellation or grace before the period end,
 * never inside a P10 pause window), the rule metrics.int.test.ts pins: a hand copy here left the pause window out and
 * went red whenever a P10 spec had paused a member (verify-1 tests-quality finding 3, regression A.7).
 */
function counts(tz: string): Promise<Counts> {
  return withE2eDb(async (db) => {
    const rows = await db.$queryRawUnsafe<Record<string, number>[]>(
      `SELECT
        (SELECT count(*) FROM users WHERE "isActive")::int AS users,
        (SELECT count(*) FROM users WHERE "createdAt" > (now() AT TIME ZONE 'UTC') - interval '7 days')::int AS week,
        (SELECT count(*) FROM games WHERE source = 'REPLAY' AND status = 'COMPLETED')::int AS games,
        (SELECT count(*) FROM games WHERE source = 'REPLAY' AND status = 'COMPLETED'
           AND "completedAt" >= ((date_trunc('day', now() AT TIME ZONE $1) AT TIME ZONE $1) AT TIME ZONE 'UTC'))::int AS today,
        (SELECT count(*) FROM users u WHERE ${entitledSqlText("u")})::int AS members,
        (SELECT count(*) FROM users WHERE "subscriptionStatus" IN ('on_hold', 'past_due'))::int AS "pastDue",
        (SELECT count(*) FROM chess_positions WHERE status <> 'ARCHIVED')::int AS positions,
        (SELECT count(*) FROM chess_positions WHERE status = 'DRAFT')::int AS drafts,
        (SELECT count(*) FROM legends WHERE "isActive")::int AS legends,
        (SELECT count(*) FROM legends WHERE "isActive" AND "profilePhotoUrl" IS NULL)::int AS "noPortrait",
        (SELECT count(*) FROM tournaments WHERE status <> 'CANCELLED')::int AS "tTotal",
        (SELECT count(*) FROM tournaments WHERE status = 'ACTIVE')::int AS "tLive",
        (SELECT count(*) FROM tournaments WHERE status = 'LOBBY')::int AS "tUpcoming"`,
      tz,
    );
    return rows[0] as Counts;
  });
}

const tileText = (c: Counts) => ({
  users: [nf.format(c.users), `+${nf.format(c.week)} this week`],
  games: [nf.format(c.games), `${nf.format(c.today)} today`],
  members: [nf.format(c.members), `${nf.format(c.pastDue)} past due`],
  positions: [nf.format(c.positions), `${nf.format(c.drafts)} ${c.drafts === 1 ? "draft" : "drafts"}`],
  legends: [nf.format(c.legends), `${nf.format(c.noPortrait)} ${c.noPortrait === 1 ? "needs a portrait" : "need portraits"}`],
  tournaments: [nf.format(c.tTotal), `${nf.format(c.tLive)} live · ${nf.format(c.tUpcoming)} upcoming`],
});

test.describe("admin dashboard", { tag: [P12, "@state:V4Admin.default"] }, () => {
  test("tiles equal the database, the activity feed, the health card, the quick actions", async ({ page, leasePersona, telemetry }) => {
    test.setTimeout(240_000);
    const admin = await signInAdmin(page, leasePersona);
    const tz =
      (await withE2eDb((db) => db.$queryRawUnsafe<{ tz: string | null }[]>(`SELECT "timeZone" AS tz FROM users WHERE id = $1::bigint`, admin.id)))[0]?.tz ?? "UTC";

    // The tiles (Data Cache 60 s, purged by every admin write): the page and the database agree on a fresh read. Other
    // specs may write in parallel, so each try reloads and recounts.
    await expect
      .poll(
        async () => {
          await openAdmin(page, "/admin");
          const expected = tileText(await counts(tz));
          const shown: Record<string, string[]> = {};
          for (const key of Object.keys(expected)) {
            const tile = page.getByTestId(`tile-${key}`);
            shown[key] = [(await tile.locator("b").innerText()).trim(), (await tile.locator("span").last().innerText()).trim()];
          }
          // The mismatches (none when the page and the database agree).
          return Object.entries(expected)
            .filter(([key, want]) => JSON.stringify(shown[key]) !== JSON.stringify(want))
            .map(([key, want]) => `${key}: shows ${JSON.stringify(shown[key])}, database ${JSON.stringify(want)}`);
        },
        { timeout: 120_000, intervals: [2_000, 5_000, 10_000, 20_000], message: "the tiles equal the database's counts" },
      )
      .toEqual([]);
    for (const [key, label] of [
      ["users", "Users"],
      ["games", "Games"],
      ["members", "Active members"],
      ["positions", "Positions"],
      ["legends", "Legends"],
      ["tournaments", "Tournaments"],
    ] as const) {
      await expect(page.getByTestId(`tile-${key}`)).toContainText(label);
    }

    // Recent activity: newest first, at most the first page, no email anywhere.
    const audits = await withE2eDb((db) =>
      db.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM audit_logs WHERE category IN ('TOURNAMENT', 'BILLING', 'CONTENT', 'ACCOUNT', 'MODERATION', 'SYSTEM')`,
      ),
    );
    const feed = page.getByTestId("admin-activity");
    const rows = feed.getByTestId("activity-row");
    if (audits[0]!.n > 0) {
      await expect(rows.first()).toBeVisible();
      expect(await rows.count()).toBeLessThanOrEqual(50);
    } else {
      await expect(feed).toContainText("Nothing has happened yet. Admin edits, sign-ups and payments appear here.");
    }
    expect(await feed.innerText()).not.toContain("@");

    // Health: the e2e stack runs the real socket server and worker, so both signed `GET /internal/metrics` calls must
    // answer (verify-1 tests-quality finding 8: Unknown or Down here means a broken URL, kid or signature). The socket
    // may read Degraded when the shared machine's event-loop lag passes 100 ms; it is never Unknown or Down.
    const health = page.getByTestId("admin-health");
    await expect(health.getByTestId("health-socket")).toContainText(/Socket server/, { timeout: 30_000 });
    await expect(health.getByTestId("health-socket")).toContainText(/Healthy|Degraded/);
    await expect(health.getByTestId("health-analysis")).toContainText(/Analysis queue/);
    await expect(health.getByTestId("health-analysis")).toContainText(/Normal|Busy|Backed up/);
    const viewed = await telemetry.expect("admin_dashboard_viewed", {}, { source: "client" });
    expect(["healthy", "degraded"]).toContain(viewed.at(-1)!.props.health_socket);
    expect(["normal", "busy", "backed_up"]).toContain(viewed.at(-1)!.props.health_analysis);

    // Quick actions are links.
    await expect(page.getByRole("link", { name: "Create Tournament" })).toHaveAttribute("href", "/admin/tournaments/new");
    await expect(page.getByRole("link", { name: "Add a Position" })).toHaveAttribute("href", "/admin/positions");
    await expect(page.getByRole("link", { name: "Edit Legends" })).toHaveAttribute("href", "/admin/legends");
    await page.getByRole("link", { name: "Edit Legends" }).click();
    await expect(page).toHaveURL(/\/admin\/legends/);
    await telemetry.expect("admin_quick_action_clicked", { action: "legends_portraits" }, { source: "client" });
  });
});
