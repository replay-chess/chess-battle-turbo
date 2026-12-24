/**
 * The own profile: ME-6a/b `GET/PATCH /api/me/profile`, ME-8 `POST /api/me/avatar/upload-url` and ME-19…21 (phase-10
 * plan §7.3, §8.16, §12.2 `me-profile.test.ts`; D11, D12) on a real Postgres, with the avatar going through a local
 * S3-compatible fake that checks SigV4 like R2 (test/helpers/s3-fake.ts; never real R2):
 *   - the presigned PUT is bound to `avatars/{ref}/…` and signs content-type and content-length: the declared upload
 *     succeeds, a PUT with another type or size is refused 403 by the fake;
 *   - PATCH with the uploaded key HEAD-verifies the object and stores `avatarKey` + the media URL; a key that was never
 *     uploaded, or another member's prefix → 409 `avatar_missing`; `initials` clears both; the previous object is
 *     deleted in `after()`; one `audit_logs` row names the changed fields (never values);
 *   - display name and bio rules (the shared profile.rules messages), the P9 share flip on PRIVATE, the `player:{key}`
 *     purge and `profile:updated` to the member's own room in `after()`;
 *   - ME-19…21 read the member's own rows (all sources) with `private-etag`.
 * Skipped unless TEST_DATABASE_URL is set.
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { ErrorEnvelope, ok } from "@repo/contracts/http/envelope";
import { MilestonesData, PlayerPublic, PlayerStatsDTO, RatingHistory } from "@repo/contracts/http/players";
import { AvatarUploadData, MSG, MyProfile } from "@repo/contracts/http/profile";
import { Prisma, PrismaClient } from "@repo/db";
import type { RouteHandler } from "@/lib/api/route";
import type { Viewer } from "@/lib/auth/viewer";
import { installTestDeps, noParams, request, viewerFixture } from "../helpers/route-harness";
import { startS3Fake, type S3Fake } from "../helpers/s3-fake";
import { cleanPlayers, makePlayer, playGames, runId, type Player } from "./players-world";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

const CREDS = { accessKeyId: `AKTEST${randomBytes(6).toString("hex")}`, secretAccessKey: randomBytes(24).toString("base64") };
const ENV_NAMES = ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET", "R2_ENDPOINT", "NEXT_PUBLIC_MEDIA_URL", "NEXT_PUBLIC_APP_ENV", "ALLOW_TEST_HOOKS", "INTERNAL_API_SECRET"] as const;

describe("P10 own profile (Postgres + S3 fake)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db!: PrismaClient;
  const run = runId();
  let me!: Player;
  let other!: Player;
  let s3!: S3Fake;
  const saved = new Map<string, string | undefined>();
  const purged: string[] = [];
  const emits: { event: string; targets: { userRef: string }[]; data: Record<string, unknown> }[] = [];
  const restores: (() => void)[] = [];
  const H: Record<string, RouteHandler> = {};

  before(async () => {
    for (const n of ENV_NAMES) saved.set(n, process.env[n]);
    s3 = await startS3Fake(CREDS);
    Object.assign(process.env, {
      R2_ACCOUNT_ID: "p10testaccount",
      R2_ACCESS_KEY_ID: CREDS.accessKeyId,
      R2_SECRET_ACCESS_KEY: CREDS.secretAccessKey,
      R2_BUCKET: "media-test",
      R2_ENDPOINT: s3.url,
      NEXT_PUBLIC_MEDIA_URL: "https://media.example.test",
      NEXT_PUBLIC_APP_ENV: "test",
      ALLOW_TEST_HOOKS: "1",
      INTERNAL_API_SECRET: `web:${randomBytes(32).toString("base64")}`,
    });
    db = new PrismaClient();
    me = await makePlayer(db, "ea", run, { displayName: "Owl Before" });
    other = await makePlayer(db, "eb", run);
    await playGames(db, me, other, { count: 6 });
    await db.$executeRaw(Prisma.sql`INSERT INTO shares (code, kind, "ownerId", fen, "showUsername", "createdAt")
      VALUES (${`p${run}`.slice(0, 10)}, 'POSITION'::"ShareKind", ${me.id}, '8/8/8/8/8/8/8/K6k w - - 0 1', true, now())`);
    const profile = await import("@/lib/services/profile");
    const emit = await import("@/lib/prefs/emit.server");
    restores.push(profile.setAccountV3Flag(async () => true));
    restores.push(profile.setPlayerPurger({ page: (tag) => void purged.push(`page:${tag}`), cdn: async (tag) => void purged.push(`cdn:${tag}`) }));
    restores.push(
      emit.setPrefsEmitTransport(async (_t, init) => {
        emits.push(JSON.parse(String(init?.body)));
        return new Response("{}", { status: 202 });
      }),
    );
    const prof = await import("@/app/api/me/profile/route");
    H.get = prof.GET as RouteHandler;
    H.patch = prof.PATCH as RouteHandler;
    H.upload = (await import("@/app/api/me/avatar/upload-url/route")).POST as RouteHandler;
    H.history = (await import("@/app/api/me/rating-history/route")).GET as RouteHandler;
    H.stats = (await import("@/app/api/me/stats/route")).GET as RouteHandler;
    H.overview = (await import("@/app/api/me/profile/overview/route")).GET as RouteHandler;
    H.milestones = (await import("@/app/api/me/milestones/route")).GET as RouteHandler;
  });

  after(async () => {
    for (const r of restores.reverse()) r();
    for (const [n, v] of saved) {
      if (v === undefined) delete process.env[n];
      else process.env[n] = v;
    }
    await db.$executeRaw(Prisma.sql`DELETE FROM shares WHERE "ownerId" = ${me.id}`);
    await db.$executeRaw(Prisma.sql`DELETE FROM audit_logs WHERE "actorUserId" = ${me.id}`);
    await cleanPlayers(db, [me, other]);
    await db.$disconnect();
    await s3.close();
  });

  const viewer = (): Viewer => viewerFixture({ id: me.id, ref: me.ref, user: { name: me.name, ratingLabel: "Blitz 1500" } });

  async function call(handler: RouteHandler, method: string, path: string, body?: unknown) {
    const t = installTestDeps({ env: { ROUTE_VALIDATE_RESPONSES: "1" }, userId: "user_me", viewer: viewer(), clock: Date.now() });
    try {
      const res = await handler(
        request(path, { method, ...(body !== undefined ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}) }),
        noParams(),
      );
      const text = await res.text();
      for (const task of t.recorded.afterTasks) await task();
      return { res, text };
    } finally {
      t.restore();
    }
  }

  async function upload(bytes: Buffer, type = "image/png"): Promise<AvatarUploadData> {
    const r = await call(H.upload!, "POST", "/api/me/avatar/upload-url", { contentType: type, bytes: bytes.length });
    assert.equal(r.res.status, 200, r.text);
    const data = ok(AvatarUploadData).parse(JSON.parse(r.text)).data;
    const put = await fetch(data.uploadUrl, { method: "PUT", headers: { "content-type": data.headers["content-type"]! }, body: new Uint8Array(bytes) });
    assert.equal(put.status, 200, await put.text());
    return data;
  }

  it("ME-6a: the editable profile", async () => {
    const r = await call(H.get!, "GET", "/api/me/profile");
    const p = ok(MyProfile).parse(JSON.parse(r.text)).data;
    assert.equal(p.username, me.username);
    assert.equal(p.displayName, "Owl Before");
    assert.equal(p.visibility, "public");
    assert.equal(p.avatarUrl, null);
    // The preview shows the public profile's headline (verify-1 UI7): the rating the 6 games played above wrote to the
    // member's player_ratings row, never the viewer's shell label ("Blitz 1500").
    const [pr] = await db.$queryRaw<{ pool: string; rating: number }[]>(
      Prisma.sql`SELECT pool::text AS pool, round(rating)::int AS rating FROM player_ratings WHERE "userId" = ${me.id} ORDER BY games DESC LIMIT 1`,
    );
    assert.ok(pr, "the played games rated the member");
    assert.equal(p.headlineRating, `${pr.pool} ${pr.rating}`);
    assert.notEqual(p.headlineRating, "Blitz 1500");
    assert.equal(r.res.headers.get("cache-control"), "private, no-store");
  });

  it("ME-8: the presign binds the key to the member and signs type and size (the fake refuses anything else)", async () => {
    const png = randomBytes(3_000);
    const r = await call(H.upload!, "POST", "/api/me/avatar/upload-url", { contentType: "image/png", bytes: png.length });
    const data = ok(AvatarUploadData).parse(JSON.parse(r.text)).data;
    assert.match(data.key, new RegExp(`^avatars/${me.ref}/[0-9a-f-]{36}\\.png$`));
    assert.equal(data.publicUrl, `https://media.example.test/${data.key}`);
    assert.deepEqual(data.headers, { "content-length": String(png.length), "content-type": "image/png" });
    const wrongType = await fetch(data.uploadUrl, { method: "PUT", headers: { "content-type": "image/webp" }, body: new Uint8Array(png) });
    assert.equal(wrongType.status, 403, "another content-type breaks the signature");
    const wrongSize = await fetch(data.uploadUrl, { method: "PUT", headers: { "content-type": "image/png" }, body: new Uint8Array(Buffer.concat([png, Buffer.from([1])])) });
    assert.equal(wrongSize.status, 403, "another size breaks the signature");
    const okPut = await fetch(data.uploadUrl, { method: "PUT", headers: { "content-type": "image/png" }, body: new Uint8Array(png) });
    assert.equal(okPut.status, 200);
    const tooBig = await call(H.upload!, "POST", "/api/me/avatar/upload-url", { contentType: "image/png", bytes: 2_097_153 });
    assert.equal(tooBig.res.status, 400, "over 2 MiB fails validation");
  });

  it("ME-6b avatar: HEAD-verified upload stored; a missing or foreign key → 409 avatar_missing; initials clear; the old object goes", async () => {
    const first = await upload(randomBytes(2_048));
    const r1 = await call(H.patch!, "PATCH", "/api/me/profile", { avatar: { kind: "upload", key: first.key } });
    assert.equal(r1.res.status, 200, r1.text);
    assert.equal(ok(MyProfile).parse(JSON.parse(r1.text)).data.avatarUrl, first.publicUrl);
    const row = await db.$queryRaw<{ avatarKey: string; avatarUrl: string }[]>(Prisma.sql`SELECT "avatarKey", "avatarUrl" FROM users WHERE id = ${me.id}`);
    assert.deepEqual(row[0], { avatarKey: first.key, avatarUrl: first.publicUrl });

    const never = `avatars/${me.ref}/00000000-0000-4000-8000-000000000000.png`;
    const missing = await call(H.patch!, "PATCH", "/api/me/profile", { avatar: { kind: "upload", key: never } });
    assert.equal(missing.res.status, 409);
    assert.equal(ErrorEnvelope.parse(JSON.parse(missing.text)).error.details?.reason, "avatar_missing");
    const foreign = await call(H.patch!, "PATCH", "/api/me/profile", { avatar: { kind: "upload", key: `avatars/${other.ref}/00000000-0000-4000-8000-000000000000.png` } });
    assert.equal(foreign.res.status, 409);

    const second = await upload(randomBytes(1_024), "image/webp");
    await call(H.patch!, "PATCH", "/api/me/profile", { avatar: { kind: "upload", key: second.key } });
    assert.equal(s3.objects.has(`media-test/${first.key}`), false, "the previous avatar was deleted in after()");
    assert.equal(s3.objects.has(`media-test/${second.key}`), true);
    const init = await call(H.patch!, "PATCH", "/api/me/profile", { avatar: { kind: "initials" } });
    assert.equal(ok(MyProfile).parse(JSON.parse(init.text)).data.avatarUrl, null);
    const cleared = await db.$queryRaw<{ avatarKey: string | null }[]>(Prisma.sql`SELECT "avatarKey" FROM users WHERE id = ${me.id}`);
    assert.equal(cleared[0]!.avatarKey, null);
  });

  it("ME-6b blocked words (docs/native 11 B13): refused by field; a name stored before the rule does not lock the profile", async () => {
    for (const [body, field] of [
      [{ displayName: "Fucking Owl" }, "displayName"],
      [{ bio: "you are all wankers" }, "bio"],
    ] as const) {
      const r = await call(H.patch!, "PATCH", "/api/me/profile", body);
      assert.equal(r.res.status, 400, r.text);
      const error = (JSON.parse(r.text) as { error: { code: string; fields: Record<string, string> } }).error;
      assert.equal(error.code, "validation_failed");
      assert.deepEqual(Object.keys(error.fields), [field]);
      assert.ok(!r.text.includes("wankers"), "the text is not echoed");
    }
    const [before] = await db.$queryRaw<{ displayName: string | null; countryCode: string | null }[]>(Prisma.sql`SELECT "displayName", "countryCode" FROM users WHERE id = ${me.id}`);
    await db.$executeRaw(Prisma.sql`UPDATE users SET "displayName" = 'Shitty Owl' WHERE id = ${me.id}`);
    const other = await call(H.patch!, "PATCH", "/api/me/profile", { displayName: "Shitty Owl", countryCode: "NO" });
    assert.equal(other.res.status, 200, other.text);
    await db.$executeRaw(Prisma.sql`UPDATE users SET "displayName" = ${before!.displayName}, "countryCode" = ${before!.countryCode} WHERE id = ${me.id}`);
  });

  it("ME-6b fields: rules, audit (names only), purge, profile:updated, the P9 share flip on PRIVATE", async () => {
    purged.length = 0;
    emits.length = 0;
    const short = await call(H.patch!, "PATCH", "/api/me/profile", { displayName: "Al" });
    assert.equal(short.res.status, 400);
    assert.match(short.text, new RegExp(MSG.nameShort));
    const link = await call(H.patch!, "PATCH", "/api/me/profile", { bio: "find me at www.example.com" });
    assert.equal(link.res.status, 400);
    assert.match(link.text, new RegExp(MSG.bioLink));
    const r = await call(H.patch!, "PATCH", "/api/me/profile", { displayName: "  Owl   After ", bio: "Line one\nline two", countryCode: "IN", visibility: "private" });
    assert.equal(r.res.status, 200, r.text);
    const p = ok(MyProfile).parse(JSON.parse(r.text)).data;
    assert.equal(p.displayName, "Owl After", "NFC, trimmed, whitespace collapsed");
    assert.equal(p.bio, "Line one line two", "newlines collapsed");
    assert.equal(p.countryCode, "IN");
    assert.equal(p.visibility, "private");
    const share = await db.$queryRaw<{ showUsername: boolean }[]>(Prisma.sql`SELECT "showUsername" FROM shares WHERE "ownerId" = ${me.id}`);
    assert.equal(share[0]!.showUsername, false, "P9 handoff: a private profile stops showing the username on its shares");
    const audits = await db.$queryRaw<{ action: string; meta: { fields: string } }[]>(Prisma.sql`SELECT action, meta FROM audit_logs
      WHERE "actorUserId" = ${me.id} AND action = 'account.profile_updated' ORDER BY id DESC LIMIT 1`);
    assert.equal(audits[0]!.meta.fields, "displayName,bio,country,visibility");
    assert.doesNotMatch(JSON.stringify(audits[0]!.meta), /Owl After|Line one/, "field names, never values");
    const tag = `player:${me.username.toLowerCase()}`;
    assert.deepEqual(purged, [`page:${tag}`, `cdn:${tag}`]);
    assert.deepEqual(
      emits.map((e) => [e.event, e.targets, e.data]),
      [["profile:updated", [{ userRef: me.ref }], { v: 1, fields: ["displayName", "bio", "country", "visibility"], private: true }]],
    );
  });

  it("native 11 B4: the own profile page as data, private profile included; private-etag; no_username before a name", async () => {
    const r = await call(H.overview!, "GET", "/api/me/profile/overview");
    assert.equal(r.res.status, 200, r.text);
    assert.equal(r.res.headers.get("cache-control"), "private, no-cache");
    assert.ok(r.res.headers.get("etag"));
    const own = ok(PlayerPublic).parse(JSON.parse(r.text)).data;
    const { loadOwnProfile } = await import("@/lib/data/players");
    const { rawDb } = await import("@/lib/games/snapshot.server");
    assert.deepEqual(own, ok(PlayerPublic).parse({ data: (await loadOwnProfile(rawDb(db), me.id, new Date()))!.body }).data, "what /u/<own name> renders");
    assert.equal(own.access, "full", "a private profile is full to its owner");
    await db.$executeRaw(Prisma.sql`UPDATE users SET username = NULL, "usernameKey" = NULL WHERE id = ${me.id}`);
    try {
      const none = await call(H.overview!, "GET", "/api/me/profile/overview");
      assert.equal(none.res.status, 404);
      assert.deepEqual(ErrorEnvelope.parse(JSON.parse(none.text)).error.details, { reason: "no_username" });
    } finally {
      await db.$executeRaw(Prisma.sql`UPDATE users SET username = ${me.username}, "usernameKey" = ${me.username!.toLowerCase()} WHERE id = ${me.id}`);
    }
  });

  it("ME-19…21: the member's own history, stats and milestones (private profile allowed), private-etag", async () => {
    const h = await call(H.history!, "GET", "/api/me/rating-history?pool=blitz");
    assert.equal(h.res.status, 200, h.text);
    assert.ok(ok(RatingHistory).parse(JSON.parse(h.text)).data.points.length >= 2);
    assert.equal(h.res.headers.get("cache-control"), "private, no-cache");
    assert.ok(h.res.headers.get("etag"));
    const s = await call(H.stats!, "GET", "/api/me/stats?pool=blitz");
    const stats = ok(PlayerStatsDTO).parse(JSON.parse(s.text)).data;
    assert.equal(stats.games, 6);
    const m = await call(H.milestones!, "GET", "/api/me/milestones");
    const ms = ok(MilestonesData).parse(JSON.parse(m.text)).data;
    assert.deepEqual(ms.achieved, []);
    assert.ok(ms.next.length > 0, "a member with no rows sees the catalogue's first goals");
  });
});
