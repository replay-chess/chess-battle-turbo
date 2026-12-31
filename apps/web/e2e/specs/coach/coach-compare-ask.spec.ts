// Ask from the legend compare (phase-07 plan §12.5 `coach-compare-ask.spec.ts`, §4.5; owner test T15). @p7
//
// Member A's seeded legend game (the P3 review seed: a LEGEND_BOT game with its comparison row). The seed writes no
// analysis for it, so the spec first opens its review, which queues the analysis (USER_OPENED) that the e2e worker runs
// (fake engine), and waits until CO-1 says `done` (other specs' review visits do the same; an analysed game is the
// normal state). Then /review/<ref>/legend → Ask → `/review/<ref>/coach?ply=<divergence>&from=compare` (the ply is the
// compare payload's first divergence, T15), and the coach opens READY on that ply: its position label is CO-1's label
// for that ply (verify-2 TQ F3: the not-ready branch never proved the coach used the ply).
import { coachDevice, expect, gotoOk, test } from "../../fixtures/coach";

test.describe.configure({ mode: "serial" });

type CompareWire = { divergence?: { ply: number } | null; practice?: { ply: number } };

test.describe("coach compare ask on desktop-1440", () => {
  test.use(coachDevice("desktop-1440"));

  test("legend compare → Ask → the divergence ply with from=compare @p7", async ({ page, member, seeded, reviewDb }) => {
    test.setTimeout(240_000);
    await member("A");
    type ContextWire = { data: { analysis: { status: string }; plyView?: { ply: number; position: { label: string } } | null } };
    const context = async (ply?: number) => {
      const res = await page.request.get(`/api/coach/context?scope=game&gameRef=${seeded.LEGEND}${ply === undefined ? "" : `&ply=${ply}`}`);
      expect(res.status()).toBe(200);
      return ((await res.json()) as ContextWire).data;
    };
    await gotoOk(page, `/review/${seeded.LEGEND}`);
    await expect.poll(async () => (await context()).analysis.status, { timeout: 150_000, intervals: [2_000, 5_000] }).toBe("done");
    await gotoOk(page, `/review/${seeded.LEGEND}/legend`);
    const ask = page.locator('[data-testid="compare-ask"]:visible, [data-testid="compare-bar-ask"]:visible').first();
    await expect(ask).toBeVisible({ timeout: 60_000 });
    await ask.click();
    await page.waitForURL(new RegExp(`/review/${seeded.LEGEND}/coach\\?ply=(\\d+)&from=compare$`), { timeout: 60_000 });
    const ply = Number(/ply=(\d+)/.exec(page.url())?.[1]);
    // T15: exactly the compare payload's first divergence (else its practice ply), as the compare screen reads it.
    const compare = await page.request.get(`/api/review/${seeded.LEGEND}/legend`);
    expect(compare.status()).toBe(200);
    const body = (await compare.json()) as { data?: CompareWire } & CompareWire;
    const dto = body.data ?? body;
    const expected = dto.divergence?.ply ?? dto.practice?.ply;
    expect(typeof expected, "the compare payload names a ply").toBe("number");
    expect(ply).toBe(expected);
    await expect(page.getByTestId("coach-root")).toBeVisible({ timeout: 60_000 });
    // Ready on that ply: the label the screen shows is CO-1's label for exactly this ply.
    await expect(page.getByTestId("coach-root")).not.toHaveAttribute("data-phase", /loading|not_ready/, { timeout: 60_000 });
    const atPly = await context(ply);
    expect(atPly.plyView?.ply, "CO-1 at the URL's ply").toBe(ply);
    await expect(page.getByTestId("coach-position-label").filter({ visible: true }).first()).toHaveText(atPly.plyView!.position.label);
    expect(await reviewDb.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM game_analyses ga JOIN games g ON g.id = ga."gameId" WHERE g."referenceId" = ${seeded.LEGEND}`).toEqual([{ n: 1 }]);
  });
});
