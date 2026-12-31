/**
 * OG-1 `/og/challenge/<code>` (phase-09 plan §7.1, §12.2 `og.test.ts`) against a real Postgres: a challenge created by
 * the real CHL-1 use case (@repo/domain/play createChallenge, a seed:content legend start and a standard start) is read
 * by the same projection the route's tagged loader caches, and the image response is a 1200 × 630 PNG (read from the
 * IHDR bytes) with the §7.1 headers: `Cache-Control: public, max-age=86400`, `Vercel-CDN-Cache-Control: public,
 * s-maxage=31536000`, `Vercel-Cache-Tag: challenge:<code>,user:<creatorRef>`, and the CDN tag set through the Vercel
 * runtime too. An unknown or malformed code is the generic card with `max-age=60` and no tag. satori fetches the piece
 * images from the site origin; they are served from public/ (the app's own assets).
 *
 * Skipped unless TEST_DATABASE_URL is set. Local hosts only.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import * as nodeModule from "node:module";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { Prisma, createPrismaClient, type PrismaClient } from "@repo/db";

const STUB = "data:text/javascript,export%20%7B%7D";
if (typeof nodeModule.registerHooks === "function") {
  nodeModule.registerHooks({
    resolve: (specifier, context, next) => (specifier === "server-only" ? { url: STUB, shortCircuit: true } : next(specifier, context)),
  });
}
// tsconfig has jsx: "preserve", so tsx compiles the cards' JSX to React.createElement (classic runtime).
(globalThis as { React?: typeof React }).React = React;

const url = process.env.TEST_DATABASE_URL;
if (url) {
  if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(new URL(url).hostname)) throw new Error("local Postgres only");
  process.env.DATABASE_URL = url;
}
process.env.NEXT_PUBLIC_SITE_URL = "http://localhost:3999";
process.env.BILLING_PAYWALL = "on";

const PUBLIC = fileURLToPath(new URL("../../public", import.meta.url));
const CONTEXT = Symbol.for("@vercel/request-context");

function pngSize(bytes: Uint8Array): { width: number; height: number } {
  assert.deepEqual([...bytes.slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], "PNG signature");
  assert.equal(Buffer.from(bytes.slice(12, 16)).toString("ascii"), "IHDR");
  const view = new DataView(bytes.buffer, bytes.byteOffset);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

describe("OG-1 /og/challenge/<code> (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db!: PrismaClient;
  let creator!: { id: bigint; ref: string };
  const codes: string[] = [];
  const tags: string[] = [];
  const realFetch = globalThis.fetch;
  const g = globalThis as unknown as Record<symbol, unknown>;
  let render!: (code: string) => Promise<Response>;

  before(async () => {
    db = createPrismaClient({ datasourceUrl: url });
    g[CONTEXT] = { get: () => ({ addCacheTag: (tag: string) => void tags.push(tag) }) };
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (u.hostname === "localhost") {
        const body = await readFile(`${PUBLIC}${decodeURIComponent(u.pathname)}`);
        return new Response(new Uint8Array(body), { headers: { "content-type": "image/png" } });
      }
      return realFetch(input, init);
    }) as typeof fetch;

    const run = `${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
    const rows = await db.$queryRaw<{ id: bigint; ref: string }[]>(Prisma.sql`
      INSERT INTO users ("referenceId", code, "googleId", email, name, "subscriptionId", "subscriptionStatus", "currentPeriodEnd", "updatedAt")
      VALUES (${`cogf${run}`.padEnd(25, "0").slice(0, 25)}, ${`ogf${run}`.slice(0, 20)}, ${`user_ogf_${run}`}, ${`ogf-${run}@test.invalid`},
              'Magnus Fan Club', ${`sub_ogf_${run}`}, 'active', (now() AT TIME ZONE 'UTC') + interval '20 days', (now() AT TIME ZONE 'UTC'))
      RETURNING id, "referenceId" AS ref`);
    creator = rows[0]!;

    const { createChallenge, getChallengePublic } = await import("@repo/domain/play");
    const { challengeDeps, setChallengeLegendSource } = await import("@/lib/data/challenges");
    const { readPositionForPlay, readPracticePositions } = await import("@/lib/play/legend-source.read");
    const { rawDb, rawTransaction } = await import("@/lib/games/snapshot.server");
    const { prisma } = await import("@/lib/prisma");
    setChallengeLegendSource((slug) => readPositionForPlay(rawDb(prisma), slug));
    const deps = { ...challengeDeps(), origin: "http://localhost:3999", transaction: rawTransaction(prisma) };
    const slug = (await readPracticePositions(rawDb(prisma))).items[0]!.slug;
    for (const body of [
      { startFrom: "start" as const, tc: "5+3" as const, color: "black" as const, rated: true },
      { startFrom: "legend" as const, positionSlug: slug, tc: "10+0" as const, color: "random" as const, rated: true },
    ]) {
      codes.push((await createChallenge(rawDb(prisma), { creatorId: creator.id, body }, deps)).data.code);
    }
    const { challengeImageResponse } = await import("@/app/og/challenge/[code]/challenge-image");
    render = (code) => challengeImageResponse(code, { load: (c) => getChallengePublic(rawDb(prisma), c, challengeDeps()) });
  });

  after(async () => {
    delete g[CONTEXT];
    globalThis.fetch = realFetch;
    if (db && creator) {
      await db.$executeRaw(Prisma.sql`DELETE FROM challenges WHERE "creatorId" = ${creator.id}`);
      await db.$executeRaw(Prisma.sql`DELETE FROM users WHERE id = ${creator.id}`);
    }
    await db?.$disconnect();
    const { prisma } = await import("@/lib/prisma");
    await prisma.$disconnect();
  });

  it("a live challenge (standard and legend start) is a 1200 × 630 PNG with the day / year cache headers and both tags", async () => {
    for (const code of codes) {
      const res = await render(code);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type"), "image/png");
      assert.equal(res.headers.get("cache-control"), "public, max-age=86400");
      assert.equal(res.headers.get("vercel-cdn-cache-control"), "public, s-maxage=31536000");
      assert.equal(res.headers.get("vercel-cache-tag"), `challenge:${code},user:${creator.ref}`);
      assert.equal(res.headers.get("set-cookie"), null);
      const bytes = new Uint8Array(await res.arrayBuffer());
      assert.deepEqual(pngSize(bytes), { width: 1200, height: 630 });
      assert.ok(bytes.length > 20_000, `a real card, not a blank (${bytes.length} B)`);
      assert.ok(tags.includes(`challenge:${code}`), "tagged through the Vercel runtime as well");
    }
  });

  it("an unknown or malformed code is the generic card: max-age=60, no tag", async () => {
    for (const code of ["ZZZZZZZZ", "not-a-code"]) {
      const before = tags.length;
      const res = await render(code);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type"), "image/png");
      assert.equal(res.headers.get("cache-control"), "public, max-age=60");
      assert.equal(res.headers.get("vercel-cache-tag"), null);
      assert.equal(res.headers.get("vercel-cdn-cache-control"), null);
      assert.deepEqual(pngSize(new Uint8Array(await res.arrayBuffer())), { width: 1200, height: 630 });
      assert.equal(tags.length, before);
    }
  });
});
