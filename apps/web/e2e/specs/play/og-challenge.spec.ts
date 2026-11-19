// The challenge's link preview (phase-09 plan §7.1 OG-1, §7.6, §12.4 `og-challenge.spec.ts`): the PNG is 1200 × 630
// with the §7.1 cache headers; the accept page's HTML carries an absolute og:image on NEXT_PUBLIC_SITE_URL, the page
// title, `noindex` in the robots meta and the `X-Robots-Tag: noindex` header. (The position share's OG-2 is WP-G's
// shared-position spec.) Data: user A's link written by the real CHL-1.
import { clickReady, createChallenge, expect, gotoOk, test } from "./_lib/challenge";

function pngSize(buf: Buffer): { width: number; height: number } {
  expect([...buf.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

test.describe("challenge link preview @p9", () => {
  test("OG-1 PNG + headers; the join page's og:image is absolute and the page is noindex", async ({ playerA, request }) => {
    const { code } = await createChallenge(playerA.page, { startFrom: "start", tc: "5+3", color: "black", rated: true });
    const img = await request.get(`/og/challenge/${code}`);
    expect(img.status()).toBe(200);
    expect(img.headers()["content-type"]).toBe("image/png");
    expect(img.headers()["cache-control"]).toBe("public, max-age=86400");
    expect(img.headers()["vercel-cdn-cache-control"]).toBe("public, s-maxage=31536000");
    expect(img.headers()["vercel-cache-tag"]).toMatch(new RegExp(`^challenge:${code},user:c[a-z0-9]+$`));
    expect(pngSize(await img.body())).toEqual({ width: 1200, height: 630 });

    const unknown = await request.get("/og/challenge/ZZZZZZZZ");
    expect(unknown.status()).toBe(200);
    expect(unknown.headers()["cache-control"]).toBe("public, max-age=60");

    const html = await request.get(`/join/${code}`);
    expect(html.status()).toBe(200);
    expect(html.headers()["x-robots-tag"]).toMatch(/\bnoindex\b/);
    expect(html.headers()["set-cookie"] ?? "").not.toMatch(/__session=/);
    const text = await html.text();
    const site = (process.env.NEXT_PUBLIC_SITE_URL ?? "").replace(/\/+$/, "");
    const og = /<meta property="og:image" content="([^"]+)"/.exec(text)?.[1];
    expect(og).toBe(`${site}/og/challenge/${code}`);
    expect(text).toMatch(/<meta name="robots" content="noindex, nofollow"/);
    expect(text).toMatch(/<title>[^<]+ challenges you · ReplayChess<\/title>/);
    await gotoOk(playerA.page, `/play/friend/${code}`);
    await clickReady(playerA.page, "challenge-cancel");
  });
});
