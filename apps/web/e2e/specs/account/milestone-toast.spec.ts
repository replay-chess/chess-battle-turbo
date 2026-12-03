// The milestone award toast (phase-10 plan §5.4 `milestone:awarded`, §8.9; build plan WP3 acceptance 3.4 "award toast";
// verify-1 plan-completeness M4: the handler existed but nothing mounted it). The whole real path: the member's first
// game sent to review through P10-1 → graded by the running worker (fake engine) → the analysis hook's debounced
// MILESTONES_EVALUATE → FIRST_REVIEW written → `milestone:awarded` through the socket → the toast on /home, where the
// app-wide listener (<AccountUserEvents/>, passive: Home holds the connection) shows it, and the Milestones tab has it.
// Data: pool user leased to `p10-unlinked` (2 legend practice games written by the persona writer, none graded, no
// milestone); the member is "enrolled in P10" the way a real member is, by a push device (DEV-3's sink, stored through
// the product's upsert). Postgres rc-p10-dev-pg.
import { mergeTests } from "@playwright/test";
import { expect, signIn, test as authTest } from "../../fixtures/auth";
import { withE2eDb } from "../../fixtures/db";
import { test as leaseTest } from "../../fixtures/lease";
import { createPushSink } from "./_notify";
import { apiJson, gameRowsByRef, openProfile, P10, userRowByEmail } from "./_profile";

const test = mergeTests(authTest, leaseTest);
type Row = { ref: string; analysisStatus: string };

test.describe("milestone toast", { tag: [P10, "@local-only"] }, () => {
  // Leased personas are shared with the other account specs: one writer at a time (CT X4, e2e/fixtures/lease.ts).
  test.describe.configure({ mode: "serial" });

  test("the first reviewed game → FIRST_REVIEW → the award toast on Home and the Milestones tab", async ({ page, leasePersona }) => {
    test.setTimeout(420_000);
    const me = await leasePersona("p10-unlinked");
    const row = await userRowByEmail(me.email);
    expect(row?.username).toMatch(/^p10l_/);
    const milestones = () =>
      withE2eDb((db) => db.$queryRawUnsafe<{ kind: string }[]>(`SELECT kind::text AS kind FROM user_milestones WHERE "userId" = $1::bigint`, row!.id));
    expect(await milestones()).toEqual([]);

    await signIn(page, me.email, "", { landing: "/home" });
    await createPushSink(page.request);

    const all = await apiJson<Row[]>(page.request, "/api/me/games?limit=30");
    expect(all.status).toBe(200);
    const ungraded = all.data.filter((r) => r.analysisStatus === "none").map((r) => r.ref);
    expect(ungraded.length).toBeGreaterThanOrEqual(1);
    const pick = ungraded.slice(0, 1);
    const res = await page.request.post("/api/me/games/review-batch", {
      data: { refs: pick },
      headers: { "Idempotency-Key": crypto.randomUUID(), "content-type": "application/json" },
    });
    expect(res.status()).toBe(200);

    // Home holds the socket; the award arrives while the member is on it.
    await page.goto("/home", { waitUntil: "domcontentloaded" });
    await expect.poll(async () => (await gameRowsByRef(pick)).map((g) => g.status).join(","), { timeout: 180_000, intervals: [1_000, 2_000, 5_000] }).toBe("DONE");
    await expect(page.getByText("First game reviewed")).toBeVisible({ timeout: 180_000 });
    expect((await milestones()).map((m) => m.kind)).toContain("FIRST_REVIEW");

    await openProfile(page, row!.username!, "?tab=milestones");
    await expect(page.getByTestId("profile-milestones")).toContainText("First game reviewed", { timeout: 30_000 });
  });
});
