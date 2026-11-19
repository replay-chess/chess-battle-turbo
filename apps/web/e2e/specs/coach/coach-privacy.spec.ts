// Coach privacy and access (phase-07 plan §12.5 `coach-privacy.spec.ts`, §11.1 authorisation matrix). @p7 @smoke
//
// The owner is the `coach-member` persona (a G-01 thread with stored answers, written by the persona writer). Member B
// (another member) opens the owner's coach URL → 404; B reads the owner's answer (CO-5), the thread page (CO-2), stops
// it (CO-9), rates it (CO-7) and retries it (CO-4) → 404 each, and the rows are unchanged; made ADMIN for one step,
// B still gets an HTTP 404 for the owner's coach page (§11.1: admin 200 only if a player). R (never a member) opening
// /coach lands on the paywall (the B26 pricing page); a signed-out visitor is sent to sign-in; and the API answers 401
// signed out.
import { coachDevice, expect, test } from "../../fixtures/coach";

test.describe.configure({ mode: "serial" });

test.describe("coach privacy on desktop-1440", () => {
  test.use(coachDevice("desktop-1440"));

  test("another member gets 404 for every coach route of the owner; R → paywall; signed out → sign-in @p7 @smoke", async ({ coach, userPage, reviewDb, browser }) => {
    test.setTimeout(240_000);
    const owner = await coach.lease("coach-member");
    const rows = await reviewDb.$queryRaw<{ msg: string; thread: string; rating: number | null; stop: Date | null }[]>`
      SELECT m."referenceId" AS msg, t."referenceId" AS thread, m.rating, m."stopRequestedAt" AS stop FROM coach_messages m
      JOIN coach_threads t ON t.id = m."threadId" WHERE m."userId" = ${owner.uid} AND m.role = 'COACH' ORDER BY m."createdAt" ASC LIMIT 1`;
    const { msg, thread } = rows[0]!;

    const b = await userPage("B", "desktop-1440");
    const page404 = await b.goto(`/review/${owner.ref}/coach`, { waitUntil: "domcontentloaded" });
    expect(page404?.status(), "B opening the owner's coach URL").toBe(404);
    expect((await b.request.get(`/api/coach/messages/${msg}`)).status(), "CO-5").toBe(404);
    expect((await b.request.get(`/api/coach/threads/${thread}/messages`)).status(), "CO-2").toBe(404);
    expect((await b.request.post(`/api/coach/messages/${msg}/stop`)).status(), "CO-9").toBe(404);
    expect((await b.request.post(`/api/coach/messages/${msg}/feedback`, { data: { rating: "down", reason: "wrong_move" } })).status(), "CO-7").toBe(404);
    expect((await b.request.post(`/api/coach/messages/${msg}/retry`, { data: {} })).status(), "CO-4").toBe(404);
    expect((await b.request.get(`/api/coach/context?scope=game&gameRef=${owner.ref}&ply=36`)).status(), "CO-1 for the owner's game").toBe(404);
    const after = await reviewDb.$queryRaw<{ rating: number | null; stop: Date | null }[]>`
      SELECT rating, "stopRequestedAt" AS stop FROM coach_messages WHERE "referenceId" = ${msg}`;
    expect(after[0]).toEqual({ rating: rows[0]!.rating, stop: rows[0]!.stop });

    // §11.1: an admin who did not play the game → a real HTTP 404 (not a 200 shell that streams the not-found UI): B
    // made ADMIN for this step only (users.role, read per request), then restored.
    const bUser = await reviewDb.$queryRaw<{ id: bigint; role: string }[]>`SELECT u.id, u.role::text AS role FROM users u WHERE u.email = ${process.env.E2E_USER_B_EMAIL ?? ""}`;
    expect(bUser.length, "member B's row").toBe(1);
    await reviewDb.$executeRaw`UPDATE users SET role = 'ADMIN' WHERE id = ${bUser[0]!.id}`;
    try {
      const adminPage = await b.goto(`/review/${owner.ref}/coach`, { waitUntil: "domcontentloaded" });
      expect(adminPage?.status(), "an admin who did not play the game").toBe(404);
      expect((await b.request.get(`/api/coach/context?scope=game&gameRef=${owner.ref}&ply=36`)).status(), "CO-1 for an admin").toBe(404);
    } finally {
      await reviewDb.$executeRaw`UPDATE users SET role = ${bUser[0]!.role}::"Role" WHERE id = ${bUser[0]!.id}`;
    }

    const r = await userPage("R", "desktop-1440");
    await r.goto("/coach", { waitUntil: "domcontentloaded" });
    await expect(r).toHaveURL(/\/pricing/, { timeout: 60_000 });
    const rApi = await r.request.get("/api/coach/suggestions?scope=general");
    expect(rApi.status(), "a non-member on CO-8").toBe(402);

    const anon = await browser.newContext();
    try {
      const p = await anon.newPage();
      await p.goto(`/review/${owner.ref}/coach`, { waitUntil: "domcontentloaded" });
      await expect(p).toHaveURL(/sign-in/, { timeout: 60_000 });
      expect((await p.request.get(`/api/coach/messages/${msg}`)).status(), "signed out").toBe(401);
    } finally {
      await anon.close();
    }
  });
});
