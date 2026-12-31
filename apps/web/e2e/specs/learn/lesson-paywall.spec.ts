// The lesson paywall (phase-08 plan §12.3 `lesson-paywall.spec.ts`, §11): the player and the complete page are for
// members only. User R (never a member) is sent to /pricing with the reason and the way back; a signed-out visitor
// to the sign-in page with `redirect_url`; and the LRN routes answer 402 / 401. Nothing is written for either.
import { expect, test } from "./_lib/lesson";

const LESSON = "/learn/lessons/morphy-opera-game?from=legend";

test("a non-member (R) is sent to /pricing; LRN-1 and LRN-2 answer 402", { tag: ["@p8", "@local-only"] }, async ({ nonMemberPage: page }) => {
  test.setTimeout(180_000);
  for (const path of [LESSON, "/learn/lessons/morphy-opera-game/complete?run=00000000-0000-4000-8000-000000000000"]) {
    const res = await page.request.get(path, { maxRedirects: 0, headers: { accept: "text/html" }, timeout: 120_000 });
    expect([302, 303, 307, 308], `${path}: a redirect`).toContain(res.status());
    const url = new URL(res.headers()["location"] ?? "", "http://localhost");
    expect(url.pathname, `${path}: to the pricing page`).toBe("/pricing");
    expect(url.searchParams.get("reason")).toMatch(/^(trial_available|trial_used|expired|payment_failed|required)$/);
    expect(url.searchParams.get("redirect_url")).toMatch(/^\/learn\/lessons\/morphy-opera-game/);
  }
  const calls: [string, string, unknown?][] = [
    ["GET", "/api/learn/progress?scope=all"],
    ["POST", "/api/learn/lessons/morphy-opera-game/progress", { runId: "3d6f0c8e-6a51-4c3b-9a7e-0a1b2c3d4e5f", events: [{ type: "start", seq: 1, resume: false, contentVersion: 1 }] }],
  ];
  for (const [method, path, body] of calls) {
    const status = await page.evaluate(
      async ({ method, path, body }) => {
        const res = await fetch(path, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
        const json = (await res.json().catch(() => null)) as { error?: { code?: string } } | null;
        return `${res.status} ${json?.error?.code ?? ""}`;
      },
      { method, path, body },
    );
    expect(status, `${method} ${path}`).toBe("402 subscription_required");
  }
});

test("a signed-out visitor is sent to sign in with the way back", { tag: ["@p8"] }, async ({ browser }) => {
  test.setTimeout(180_000);
  const context = await browser.newContext();
  try {
    // A document visit (Clerk's development handshake runs first, then the page's member gate).
    const page = await context.newPage();
    await Promise.all([
      // The way back is the lesson (middleware writes it absolute, the page gate relative: either is the lesson).
      page.waitForURL((u) => u.pathname.startsWith("/sign-in") && new URL(u.searchParams.get("redirect_url") ?? "/", u.origin).pathname === "/learn/lessons/morphy-opera-game", {
        waitUntil: "commit",
        timeout: 120_000,
      }),
      page.goto(LESSON, { waitUntil: "commit" }),
    ]);
    const api = await context.request.post("/api/learn/lessons/morphy-opera-game/progress", {
      data: { runId: "3d6f0c8e-6a51-4c3b-9a7e-0a1b2c3d4e5f", events: [{ type: "start", seq: 1, resume: false, contentVersion: 1 }] },
      maxRedirects: 0,
    });
    expect(api.status()).toBe(401);
  } finally {
    await context.close();
  }
});
