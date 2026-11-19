// S14 resume (phase-08 plan §12.3 `legend-practice-resume.spec.ts`, Q-G1): persona `learn-legend-unfinished` holds an
// unfinished Kasparov–Topalov practice game (created through P2's createLiveGame, four plies of the real game played
// through the product's checkpoint path). /play/legend/kasparov-topalov-1999 redirects to that game — no new game, no
// study — and the board shows its four moves.
import { expect, mergeTests, type Page, type TestInfo } from "@playwright/test";
import { refreshSessionClaims, signIn, test as authTest } from "../../fixtures/auth";
import { test as telemetryTest } from "../../fixtures/telemetry";
import { leasePersona } from "../../fixtures/lease";
import { poolEmail, poolSlot } from "../../fixtures/users";

const test = mergeTests(authTest, telemetryTest);
test.describe.configure({ mode: "serial" });

async function lease(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await signIn(page, poolEmail(poolSlot(testInfo.parallelIndex, 0)), "");
  await leasePersona(name, testInfo);
  await refreshSessionClaims(page);
}

test(
  "an unfinished legend game is resumed from the entry page",
  { tag: ["@p8", "@local-only", "@state:V3TryGameKT.your_move"] },
  async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    await lease(page, testInfo, "learn-legend-unfinished");
    await page.goto("/play/legend/kasparov-topalov-1999?entry=catalogue");
    await page.waitForURL(/\/game\/[^/?]+$/, { timeout: 60_000 });
    const ref = new URL(page.url()).pathname.split("/")[2]!;
    const snap = await page.request.get(`/api/games/${ref}`);
    expect(snap.status()).toBe(200);
    const s = ((await snap.json()) as { data: { snapshot: { status: string; moves: string; startPly: number; phase: string; legend?: { slug: string; seriesNo: number } } } }).data.snapshot;
    expect(s.status).toBe("IN_PROGRESS");
    expect(s.legend?.slug).toBe("kasparov-topalov-1999");
    expect(s.moves.split(" ").filter(Boolean)).toHaveLength(4);
    expect(s.phase).toBe("playing");
    const board = page.getByTestId("game-board-container");
    await expect(board).toHaveAttribute("data-ply", String(s.startPly + 4), { timeout: 30_000 });
    await expect(page.getByTestId("legend-study-card")).toHaveCount(0);
    await expect(page.getByTestId("legend-game-header")).toContainText("Kasparov vs Topalov");
    // The entry page never made a second game: the same redirect again.
    await page.goto("/play/legend/kasparov-topalov-1999");
    await page.waitForURL(new RegExp(`/game/${ref}$`), { timeout: 60_000 });
  },
);
