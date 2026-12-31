/**
 * ME-13a/b/c (`POST`/`GET /api/me/export`, `GET /api/me/export/download`) through route() on a real Postgres
 * (phase-10 plan §7.1, §7.3, §8.13, §12.2 `me-export.test.ts`):
 *   - POST → 202 `queued`, the `data_export_jobs` row and its EXPORT_BUILD job (`export:<userId>:<date>`, priority 70),
 *     a worker kick `{reason:"export"}` and `data_export_requested`; a second POST while it runs → 409 `in_flight`;
 *   - once READY (as the worker writes it) a POST inside 24 h → 429 `export_daily_limit` with `nextAllowedAt`, counted
 *     from the row (it survives restarts);
 *   - GET → the status with `ETag: "<ref>.<status>"` and a 304 for the same tag;
 *   - download → 302 to a 10-minute presigned GET on the private bucket of the local S3 fake (the fake serves it with
 *     the signature it checks), `Cache-Control: private, no-store`, `data_export_downloaded`; expired → 410 `gone`;
 *     none → 404; flag off → 404.
 * Skipped unless TEST_DATABASE_URL is set. Never real R2.
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { ExportStatusDTO } from "@repo/contracts/http/account";
import { ok } from "@repo/contracts/http/envelope";
import { Prisma, PrismaClient } from "@repo/db";
import type { RouteHandler } from "@/lib/api/route";
import type { Viewer } from "@/lib/auth/viewer";
import { installTestDeps, noParams, request, viewerFixture } from "../helpers/route-harness";
import { startS3Fake, type S3Fake } from "../helpers/s3-fake";
import { cleanPlayers, makePlayer, runId, type Player } from "./players-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

const CREDS = { accessKeyId: `AKTEST${randomBytes(6).toString("hex")}`, secretAccessKey: randomBytes(24).toString("base64") };
const ENV_NAMES = ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET", "R2_PRIVATE_BUCKET", "R2_ENDPOINT", "NEXT_PUBLIC_APP_ENV", "ALLOW_TEST_HOOKS", "ANALYSIS_WORKER_URL", "INTERNAL_API_SECRET"] as const;

describe("P10 data export routes (Postgres + S3 fake)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db!: PrismaClient;
  const run = runId();
  let me!: Player;
  let s3!: S3Fake;
  let flag = true;
  const saved = new Map<string, string | undefined>();
  const restores: (() => void)[] = [];
  const kicks: { reason: string; kinds: string[] }[] = [];
  const events: string[] = [];
  const H: Record<string, RouteHandler> = {};

  before(async () => {
    for (const n of ENV_NAMES) saved.set(n, process.env[n]);
    s3 = await startS3Fake(CREDS);
    Object.assign(process.env, {
      R2_ACCOUNT_ID: "p10testaccount",
      R2_ACCESS_KEY_ID: CREDS.accessKeyId,
      R2_SECRET_ACCESS_KEY: CREDS.secretAccessKey,
      R2_BUCKET: "media-test",
      R2_PRIVATE_BUCKET: "private-test",
      R2_ENDPOINT: s3.url,
      NEXT_PUBLIC_APP_ENV: "test",
      ALLOW_TEST_HOOKS: "1",
      ANALYSIS_WORKER_URL: "http://worker.test",
      INTERNAL_API_SECRET: `webwk:${randomBytes(32).toString("base64")}`,
    });
    db = new PrismaClient();
    me = await makePlayer(db, "ex", run);
    const [profile, kick, telemetry] = await Promise.all([
      import("@/lib/services/profile"),
      import("@/lib/services/analysis/kick"),
      import("@/lib/account/telemetry.server"),
    ]);
    restores.push(profile.setAccountV3Flag(async () => flag));
    restores.push(
      kick.setKickTransport(async (_u, init) => {
        kicks.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ draining: false, nextRunAt: null }), { status: 202 });
      }),
    );
    restores.push(telemetry.setAccountEventSink((event) => void events.push(event)));
    const exp = await import("@/app/api/me/export/route");
    H.post = exp.POST as RouteHandler;
    H.get = exp.GET as RouteHandler;
    H.download = (await import("@/app/api/me/export/download/route")).GET as RouteHandler;
  });

  after(async () => {
    for (const r of restores.reverse()) r();
    for (const [n, v] of saved) {
      if (v === undefined) delete process.env[n];
      else process.env[n] = v;
    }
    await db.$executeRaw(Prisma.sql`DELETE FROM jobs WHERE "userId" = ${me.id}`);
    await cleanPlayers(db, [me]);
    await db.$disconnect();
    await s3.close();
  });

  const viewer = (): Viewer => viewerFixture({ id: me.id, ref: me.ref, user: { name: me.name } });

  async function call(handler: RouteHandler, method: string, path: string, headers: Record<string, string> = {}) {
    const t = installTestDeps({ env: { ROUTE_VALIDATE_RESPONSES: "1" }, userId: "user_ex", viewer: viewer(), clock: Date.now() });
    try {
      const res = await handler(request(path, { method, headers, ...(method === "POST" ? { body: "{}" } : {}) }), noParams());
      const text = await res.text();
      for (const task of t.recorded.afterTasks) await task();
      return { res, json: text ? JSON.parse(text) : null };
    } finally {
      t.restore();
    }
  }

  it("POST queues one export with its job; a second POST while it runs is 409 in_flight", async () => {
    const r = await call(H.post!, "POST", "/api/me/export", { "idempotency-key": `k-${run}-1`, "content-type": "application/json" });
    assert.equal(r.res.status, 202, JSON.stringify(r.json));
    const dto = ok(ExportStatusDTO).parse(r.json).data;
    assert.equal(dto.status, "queued");
    assert.ok(dto.ref);
    assert.ok(dto.nextAllowedAt, "the next allowed request is a day later");
    const jobs = await db.$queryRaw<{ priority: number; dedupeKey: string; payload: { exportRef: string } }[]>(
      Prisma.sql`SELECT priority, "dedupeKey", payload FROM jobs WHERE kind = 'EXPORT_BUILD' AND "userId" = ${me.id}`,
    );
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0]!.priority, 70);
    assert.equal(jobs[0]!.dedupeKey, `export:${me.id}:${new Date().toISOString().slice(0, 10)}`);
    assert.equal(jobs[0]!.payload.exportRef, dto.ref);
    assert.ok(kicks.some((k) => k.reason === "export" && k.kinds.includes("EXPORT_BUILD")));
    assert.ok(events.includes("data_export_requested"));

    const again = await call(H.post!, "POST", "/api/me/export", { "idempotency-key": `k-${run}-2`, "content-type": "application/json" });
    assert.equal(again.res.status, 409);
    assert.equal(again.json.error.code, "in_flight");
  });

  it("GET: the status with its ETag, 304 for the same tag; download before READY is 404", async () => {
    const r = await call(H.get!, "GET", "/api/me/export");
    assert.equal(r.res.status, 200);
    const dto = ok(ExportStatusDTO).parse(r.json).data;
    const etag = r.res.headers.get("etag");
    assert.ok(etag && etag.includes(`${dto.ref}.queued`), String(etag));
    assert.equal((await call(H.get!, "GET", "/api/me/export", { "if-none-match": etag! })).res.status, 304);
    const dl = await call(H.download!, "GET", "/api/me/export/download");
    assert.equal(dl.res.status, 404);
    assert.equal(dl.res.headers.get("cache-control"), "private, no-store");
  });

  it("READY: 429 inside 24 h from the row; download → 302 presigned private GET (no-store); expired → 410", async () => {
    const row = (await db.$queryRaw<{ ref: string }[]>(Prisma.sql`SELECT "referenceId" AS ref FROM data_export_jobs WHERE "userId" = ${me.id}`))[0]!;
    const key = `exports/${me.ref}/${row.ref}.zip`;
    const zip = randomBytes(2048);
    // The archive in the fake's private bucket, uploaded with a presigned PUT (the fake verifies SigV4 like R2).
    const { presignPut } = await import("@/lib/r2/presign");
    const creds = { ...CREDS, endpoint: s3.url };
    const up = await presignPut(creds, { bucket: "private-test", key, contentType: "application/zip", bytes: zip.length, expiresSec: 300, now: new Date() });
    const put = await fetch(up.url, { method: "PUT", headers: up.headers, body: new Uint8Array(zip) });
    assert.equal(put.status, 200, await put.text());
    await db.$executeRaw(Prisma.sql`UPDATE data_export_jobs SET status = 'READY', "readyAt" = now() AT TIME ZONE 'UTC',
        "expiresAt" = (now() AT TIME ZONE 'UTC') + interval '7 days', "r2Key" = ${key}, bytes = ${zip.length} WHERE "referenceId" = ${row.ref}`);

    const limited = await call(H.post!, "POST", "/api/me/export", { "idempotency-key": `k-${run}-3`, "content-type": "application/json" });
    assert.equal(limited.res.status, 429);
    assert.equal(limited.json.error.details.reason, "export_daily_limit");
    assert.ok(limited.json.error.details.nextAllowedAt);

    const status = ok(ExportStatusDTO).parse((await call(H.get!, "GET", "/api/me/export")).json).data;
    assert.equal(status.status, "ready");

    const dl = await call(H.download!, "GET", "/api/me/export/download");
    assert.equal(dl.res.status, 302);
    assert.equal(dl.res.headers.get("cache-control"), "private, no-store");
    const location = new URL(dl.res.headers.get("location")!);
    assert.equal(location.origin, new URL(s3.url).origin);
    assert.equal(location.pathname, `/private-test/${key}`);
    assert.equal(location.searchParams.get("X-Amz-Expires"), "600");
    assert.match(location.searchParams.get("response-content-disposition") ?? "", /^attachment; filename="replaychess-export-\d{4}-\d{2}-\d{2}\.zip"$/);
    assert.ok(events.includes("data_export_downloaded"));
    // The presigned URL serves the member's archive from the private bucket.
    const got = await fetch(location);
    assert.equal(got.status, 200);
    assert.deepEqual(Buffer.from(await got.arrayBuffer()), zip);

    await db.$executeRaw(Prisma.sql`UPDATE data_export_jobs SET "expiresAt" = (now() AT TIME ZONE 'UTC') - interval '1 minute' WHERE "referenceId" = ${row.ref}`);
    assert.equal((await call(H.download!, "GET", "/api/me/export/download")).res.status, 410);
    assert.equal(ok(ExportStatusDTO).parse((await call(H.get!, "GET", "/api/me/export")).json).data.status, "expired");
  });

  it("flag off → 404 on all three", async () => {
    flag = false;
    try {
      assert.equal((await call(H.post!, "POST", "/api/me/export", { "idempotency-key": `k-${run}-4`, "content-type": "application/json" })).res.status, 404);
      assert.equal((await call(H.get!, "GET", "/api/me/export")).res.status, 404);
      assert.equal((await call(H.download!, "GET", "/api/me/export/download")).res.status, 404);
    } finally {
      flag = true;
    }
  });
});
