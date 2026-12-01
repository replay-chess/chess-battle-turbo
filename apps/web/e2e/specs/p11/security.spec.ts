// Phase 11 security rules over HTTP against the real server (phase-11 plan §11; §12.2/§12.3; WP-I). @p11
//   - CSRF: a signed-in member's cross-site POST /api/contact, PUT /api/consent or POST /api/feedback is refused (P1's
//     Origin check);
//   - open redirect: every attack string of §11 is dropped by GET /api/return-target (204) and never echoed into the
//     sign-in, sign-up or pricing page;
//   - return-target oracle (D23): /game/<ref> answers the same fixed `page` body for two of member A's real games and a
//     ref that does not exist (asked signed out); no FEN, no lookup;
//   - public-static routes (search, return-target, the notice) set no cookie and answer the same bytes with a session
//     cookie as without one;
//   - error pages never show the thrown message, a stack or a digest: only the Event ID.
// Data: shared member A's P3 review seed (real games); signed-out requests otherwise. Read-only.
import { expect, test } from "../review/_lib/review";

/** §11 "Open redirect" attack strings (plus the loop and the 600-char path). */
const ATTACKS = [
  "//evil.com",
  "/\\evil.com",
  "/%2F%2Fevil.com",
  "/%5Cevil",
  "/\tevil",
  "javascript:alert(1)",
  "https://evil.com",
  "/@evil.com",
  "/sign-in?redirect_url=/sign-in",
  `/${"a".repeat(600)}`,
];

test.describe("P11 security rules @p11", () => {
  // The error-page test loads /dev/throw on purpose: its 500 and the thrown error are reported, not failed on.
  test.use({ consoleGuard: "report" });
  test("CSRF: a member's cross-site mutation of contact, consent or feedback is refused", async ({ page, member }) => {
    // A signed-in member's cookies ride along on a cross-site request (the ambient authority CSRF abuses); P1's Origin
    // check refuses it. A signed-out visitor's contact form carries no authority and is rate-limited instead.
    await member("A");
    const request = page.request;
    const crossSite = { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site", "content-type": "application/json" };
    const calls = [
      request.post("/api/contact", { headers: { ...crossSite, "Idempotency-Key": crypto.randomUUID() }, data: { name: "x", email: "x@example.test", topic: "other", message: "a cross-site attempt" }, failOnStatusCode: false }),
      request.put("/api/consent", { headers: crossSite, data: { v: 1, analytics: true, replay: false, marketing: false, method: "bar" }, failOnStatusCode: false }),
      request.post("/api/feedback", { headers: crossSite, data: { eventId: "0".repeat(32), message: "x", path: "/" }, failOnStatusCode: false }),
    ];
    for (const res of await Promise.all(calls)) expect(res.status(), res.url()).toBe(403);
  });

  test("CSRF signed out: a cross-site text/plain write to contact, consent or feedback is refused (no preflight needed)", async ({ playwright, baseURL }) => {
    // FIX-1 (verify-1 security F3): a page on another site can send a "simple" POST with no preflight; without a session
    // cookie P1's rule let it through, so any page could file feedback from its visitors' browsers.
    const anon = await playwright.request.newContext({ baseURL });
    try {
      const crossSite = { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site", "content-type": "text/plain" };
      const calls = [
        anon.post("/api/feedback", { headers: crossSite, data: JSON.stringify({ message: "csrf probe", path: "/x" }), failOnStatusCode: false }),
        anon.post("/api/contact", { headers: { ...crossSite, "Idempotency-Key": crypto.randomUUID() }, data: JSON.stringify({ name: "x", email: "x@example.test", topic: "other", message: "a cross-site attempt" }), failOnStatusCode: false }),
        anon.put("/api/consent", { headers: crossSite, data: JSON.stringify({ v: 1, analytics: true, replay: false, marketing: false, method: "save", source: "banner" }), failOnStatusCode: false }),
      ];
      for (const res of await Promise.all(calls)) expect(res.status(), res.url()).toBe(403);
    } finally {
      await anon.dispose();
    }
  });

  test("open redirect: every attack string is dropped by /api/return-target and never echoed into a page", async ({ request, page }) => {
    for (const raw of ATTACKS) {
      const res = await request.get(`/api/return-target?path=${encodeURIComponent(raw)}`, { failOnStatusCode: false });
      // Over the contract's length cap the query itself is invalid (400); every other attack is a silent 204.
      const expected = raw.length > 512 ? [400, 204] : [204];
      expect(expected, `return-target ${JSON.stringify(raw.slice(0, 40))} → ${res.status()}`).toContain(res.status());
      expect(await res.text(), "nothing about the target is echoed").not.toMatch(/evil\.com|javascript:/);
    }
    for (const [base, param] of [
      ["/sign-in", "redirect_url"],
      ["/sign-up", "redirect_url"],
      ["/pricing?reason=required", "redirect_url"],
    ] as const) {
      for (const raw of ["//evil.com", "https://evil.com", "javascript:alert(1)", "/@evil.com"]) {
        const url = `${base}${base.includes("?") ? "&" : "?"}${param}=${encodeURIComponent(raw)}`;
        const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90_000 });
        expect(res?.status(), url).toBe(200);
        // The rendered page (Next's own router state in the inline flight data carries the raw URL, which is not markup).
        const markup = await page.locator("body").evaluate((b) => {
          const c = b.cloneNode(true) as HTMLElement;
          c.querySelectorAll("script, template").forEach((n) => n.remove());
          return c.outerHTML;
        });
        expect(markup, `${url}: the attack is not echoed`).not.toMatch(/evil\.com|javascript:alert/);
        // No link on the rendered page points away from this origin through the attack.
        // A same-document fragment link (the skip link, `#auth-main`) resolves against the page's own URL and goes nowhere.
        const hrefs = await page
          .locator("a[href]")
          .evaluateAll((as) => as.filter((a) => !(a.getAttribute("href") ?? "").startsWith("#")).map((a) => (a as HTMLAnchorElement).href));
        expect(hrefs.filter((h) => /evil\.com|^javascript:/.test(h)), `${url}: links`).toEqual([]);
      }
    }
  });

  test("return-target oracle: two of member A's real games and a missing ref give the same fixed body", async ({ request, seeded }) => {
    const bodies: string[] = [];
    for (const ref of [seeded.GAME, seeded.archive(2), "zzzzzzzzzzzz"]) {
      const res = await request.get(`/api/return-target?path=${encodeURIComponent(`/game/${ref}`)}`);
      expect(res.status()).toBe(200);
      const body = (await res.json()) as { data: { kind: string; fen?: unknown } };
      expect(body.data.kind).toBe("page");
      expect(body.data.fen ?? null, "no FEN for a game").toBeNull();
      bodies.push(JSON.stringify(body.data));
    }
    expect(new Set(bodies).size, `one body for every game ref: ${bodies.join(" | ")}`).toBe(1);
  });

  test("public-static routes set no cookie and ignore a session cookie", async ({ playwright, baseURL, page, member }) => {
    // Member A's real Clerk cookies (FIX-1, verify-1 tests m4): a made-up token could not show an answer that varies by viewer.
    await member("A");
    const cookie = (await page.context().cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
    expect(cookie, "member A's session cookie").toMatch(/__session(_[A-Za-z0-9-]+)?=ey/);
    const anon = await playwright.request.newContext({ baseURL });
    const withCookie = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { cookie } });
    try {
      for (const path of ["/api/search?q=pricing", "/api/return-target?path=%2Fpricing", "/api/system/notice"]) {
        const a = await anon.get(path);
        const b = await withCookie.get(path);
        expect(a.status(), path).toBe(200);
        expect(a.headers()["set-cookie"], `${path}: no Set-Cookie`).toBeUndefined();
        expect(b.headers()["set-cookie"], `${path}: no Set-Cookie with a session cookie`).toBeUndefined();
        expect(await b.text(), `${path}: the same bytes with a session cookie`).toBe(await a.text());
      }
    } finally {
      await anon.dispose();
      await withCookie.dispose();
    }
  });

  test("error pages show the Event ID only: no thrown message, stack or digest", async ({ page }) => {
    test.slow();
    for (const where of ["marketing", "auth"] as const) {
      const res = await page.goto(`/dev/throw?where=${where}`, { waitUntil: "domcontentloaded", timeout: 120_000 });
      expect(res?.status()).toBe(500);
      await expect(page.getByTestId("error-500")).toBeVisible({ timeout: 60_000 });
      const text = await page.getByTestId("error-500").innerText();
      expect(text).not.toMatch(/DevThrowError|at \S+ \(|\.tsx?:\d+|digest/i);
      await expect(page.getByTestId("event-id-value")).toHaveText(/^[0-9a-f]{12}$/);
    }
  });
});
