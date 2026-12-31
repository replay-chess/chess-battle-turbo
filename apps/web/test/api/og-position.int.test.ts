/**
 * OG-2 `GET /og/position/<code>?v=<imageVersion>` (phase-09 plan §7.1, §9.4, §12.2 `og.test.ts` rows for OG-2) on a
 * real Postgres: a share made by SP-1's own use case from a `seed:content` legend position (through the Phase 8 seam's
 * real reader), read by the route through the same tagged loader the page uses. Asserts the PNG (content type, 1200 ×
 * 630 read from the IHDR bytes, ≤ 120 kB), the §7.1 headers (browser 5 min, CDN 1 year, `share:<code>`), and that after
 * Stop Sharing (and for unknown or malformed codes) the URL answers the generic card with 60 s TTLs, byte-identical to
 * the unknown-code card. Skipped unless TEST_DATABASE_URL is set; local Postgres only.
 */
import nodeModule from "node:module";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import * as React from "react";

const STUB = "data:text/javascript,export%20%7B%7D";
if (typeof nodeModule.registerHooks === "function") {
  nodeModule.registerHooks({
    resolve: (specifier, context, next) => (specifier === "server-only" ? { url: STUB, shortCircuit: true } : next(specifier, context)),
  });
}
// tsconfig has jsx: "preserve", so tsx compiles the cards' JSX to React.createElement (classic runtime).
(globalThis as { React?: typeof React }).React = React;

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;
const PUBLIC = fileURLToPath(new URL("../../public", import.meta.url));

function assertLocal(u: string): void {
  const host = new URL(u).hostname;
  if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(host)) throw new Error(`refusing to run against ${host}: use a local Postgres`);
}

/** Width and height from a PNG's IHDR chunk. */
function pngSize(bytes: Uint8Array): { width: number; height: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.deepEqual([...bytes.slice(1, 4)].map((b) => String.fromCharCode(b)).join(""), "PNG");
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

describe("OG-2 /og/position/<code> (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  const realFetch = globalThis.fetch;
  let db!: import("@repo/db").PrismaClient;
  let harness!: typeof import("../helpers/route-harness");
  let GET!: (req: import("next/server").NextRequest, ctx: { params: Promise<{ code: string }> }) => Promise<Response>;
  let userId = 0n;
  const restores: (() => void)[] = [];
  const codes: string[] = [];
  let live = "";

  async function image(code: string): Promise<{ res: Response; bytes: Uint8Array }> {
    const t = harness.installTestDeps({ clock: Date.now() });
    try {
      const res = await GET(harness.request(`/og/position/${code}?v=1`), { params: Promise.resolve({ code }) });
      return { res, bytes: new Uint8Array(await res.clone().arrayBuffer()) };
    } finally {
      t.restore();
    }
  }

  before(async () => {
    assertLocal(url!);
    // satori fetches the piece images from the site origin: serve them from public/.
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (u.hostname === "localhost") {
        const body = await readFile(`${PUBLIC}${decodeURIComponent(u.pathname)}`);
        return new Response(new Uint8Array(body), { headers: { "content-type": "image/png" } });
      }
      return realFetch(input, init);
    }) as typeof fetch;
    harness = await import("../helpers/route-harness");
    const { PrismaClient } = await import("@repo/db");
    db = new PrismaClient({ datasourceUrl: url });
    ({ GET } = (await import("@/app/og/position/[code]/route")) as never);
    const shares = await import("@/lib/data/shares.api");
    const { rawDb } = await import("@/lib/games/snapshot.server");
    const { readPositionForPlay, readPracticePositions } = await import("@/lib/play/legend-source.read");
    const { prisma } = await import("@/lib/prisma");
    restores.push(shares.setCatalogueReader((slug) => readPositionForPlay(rawDb(prisma), slug)));
    restores.push(shares.setPositionSharePurger({ page: () => undefined, cdn: async () => undefined }));
    const run = Date.now().toString(36);
    const u = await db.user.create({
      data: { googleId: `g_ogp_${run}`, email: `ogp-${run}@example.test`, name: `og_sharer_${run}`.slice(0, 40), code: `OGP${run.slice(-6)}`.toUpperCase() },
      select: { id: true, referenceId: true, name: true },
    });
    userId = u.id;
    const viewer = harness.viewerFixture({ id: u.id, ref: u.referenceId, user: { name: u.name ?? "og" } });
    const practice = await readPracticePositions(rawDb(prisma));
    assert.ok(practice.items[0], "seed:content legend positions are loaded");
    const made = await shares.createShare(viewer, { positionSlug: practice.items[0].slug, note: "Find what the legend played here." });
    live = made.code;
    codes.push(live);
  });

  after(async () => {
    globalThis.fetch = realFetch;
    for (const r of restores.reverse()) r();
    await db.share.deleteMany({ where: { code: { in: codes } } });
    await db.user.deleteMany({ where: { id: userId } });
    await db.$disconnect();
    const { prisma } = await import("@/lib/prisma");
    await prisma.$disconnect();
  });

  it("a live share: a 1200×630 PNG ≤ 120 kB, browser 5 min, CDN 1 year, tagged share:<code>", async () => {
    const { res, bytes } = await image(live);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/png");
    assert.deepEqual(pngSize(bytes), { width: 1200, height: 630 });
    assert.ok(bytes.byteLength <= 120 * 1024, `${bytes.byteLength} B`);
    assert.equal(res.headers.get("cache-control"), "public, max-age=300");
    assert.equal(res.headers.get("vercel-cdn-cache-control"), "public, s-maxage=31536000");
    assert.equal(res.headers.get("vercel-cache-tag"), `share:${live}`);
    assert.equal(res.headers.get("set-cookie"), null);
    // An upper-case code (pasted or typed) reads the same share.
    const upper = await image(live.toUpperCase());
    assert.equal(upper.res.headers.get("vercel-cache-tag"), `share:${live}`);
  });

  it("unknown and malformed codes answer the generic card for 60 s", async () => {
    const unknown = await image("zzzzzzzz");
    assert.equal(unknown.res.status, 200);
    assert.equal(unknown.res.headers.get("content-type"), "image/png");
    assert.deepEqual(pngSize(unknown.bytes), { width: 1200, height: 630 });
    assert.equal(unknown.res.headers.get("cache-control"), "public, max-age=60");
    assert.equal(unknown.res.headers.get("vercel-cdn-cache-control"), "public, s-maxage=60");
    assert.equal(unknown.res.headers.get("vercel-cache-tag"), null);
    const malformed = await image("not-a-code!");
    assert.equal(malformed.res.headers.get("cache-control"), "public, max-age=60");
    assert.ok(Buffer.from(malformed.bytes).equals(Buffer.from(unknown.bytes)));
  });

  it("after Stop Sharing the same URL answers the generic card (never the old board or note)", async () => {
    const before = await image(live);
    const shares = await import("@/lib/data/shares.api");
    const t = harness.installTestDeps({ clock: Date.now() });
    try {
      await shares.revokePositionShare({ id: userId }, live);
    } finally {
      t.restore();
    }
    const afterRevoke = await image(live);
    const unknown = await image("zzzzzzzz");
    assert.equal(afterRevoke.res.headers.get("cache-control"), "public, max-age=60");
    assert.equal(afterRevoke.res.headers.get("vercel-cache-tag"), null);
    assert.ok(Buffer.from(afterRevoke.bytes).equals(Buffer.from(unknown.bytes)), "the generic card");
    assert.ok(!Buffer.from(afterRevoke.bytes).equals(Buffer.from(before.bytes)));
  });
});
