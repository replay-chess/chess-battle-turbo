/**
 * The P12 admin console routes (ADM-1, -2, -3a/b, -4a/b, -6a/b, -7, -9, -11, -12, -13, -14) on a real Postgres with
 * the local S3 fake for R2 (phase-12 plan §12.2 "Admin", §7.3, §10.1, §10.3, §11.1; interface check D-C, D-D).
 * ADM-8 (tournaments) is `admin-tournaments.int.test.ts` (P12-C2).
 *
 *   - authz: every route answers 401 signed out and 403 to a member (the DB role decides), and the v3 routes 404 while
 *     `admin-v3` is off for the admin;
 *   - positions: a draft from the start position; the exact §8.10 FEN copy (422 `illegal_position`); a duplicate FEN →
 *     409 `fen_taken` with the existing ref and title; `If-Match` missing or stale → 412; a publish gets a slug and
 *     enters P8's public list (buildPositionsVolume); archive needs reverification, sets ARCHIVED + isActive=false and
 *     leaves the public list; keyset paging with `meta.total` on page 1 only;
 *   - legends: P8's GET carries `version`, `portraitSource`, `portraitLicence`; create; `name_taken`; `If-Match`;
 *     ADM-9 signs `content-type` and `content-length` (the PUT to the fake succeeds; a different length is refused),
 *     rejects a wrong type and a non-square image; ADM-7 refuses a portrait URL outside the legend's prefix, an object
 *     that never arrived and a missing licence, then saves the uploaded one with its licence and source;
 *   - reports: rows written by the players' own report route (P10's SYS-6), listed per tab, resolved, 409
 *     `already_resolved`;
 *   - suspend: self → 403 `self` (before any step-up), reverification required, `isActive` flips, the Clerk side is
 *     RECORDED (never called: not a Vercel deployment), the player's profile tag is purged, the last active admin → 409;
 *   - health: the default probes answer Unknown with no socket/worker configured; the §8.9 rules on probe answers;
 *   - activity: the rows these writes produced, formatted, with no `@` anywhere;
 *   - every write: one `audit_logs` row, one `admin_action { ok: true }` with field names only, and the P8 tag purge
 *     (`admin:metrics` + the entity's catalogue tags).
 *
 * Data: players, games (played through the live finish), reports (through the report route), positions and legends
 * (through the admin routes) are created by this test and removed after it; admins are local `users.role = ADMIN`
 * rows of this test (never a Clerk user, never pool users 17-24). Skipped unless TEST_DATABASE_URL is set (a local
 * rc-p12 database).
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import {
  ActivityData,
  AdminHealth,
  AdminLegendRow,
  AdminMetrics,
  AdminPositionRow,
  AdminPositionsData,
  AdminReportsData,
  ReportRow,
  ClearProfileData,
  TakeDownShareData,
  RenameUserData,
  SuspendUserData,
  UploadTicket,
} from "@repo/contracts/http/admin";
import { ErrorEnvelope, ok } from "@repo/contracts/http/envelope";
import { BROKEN_FEN } from "@repo/domain/tournaments/__fixtures__/index";
import { Prisma, PrismaClient } from "@repo/db";
import type { RouteHandler } from "@/lib/api/route";
import type { Viewer } from "@/lib/auth/viewer";
import { installTestDeps, noParams, request, viewerFixture } from "../helpers/route-harness";
import { startS3Fake, type S3Fake } from "../helpers/s3-fake";
import { cleanPlayers, makePlayer, playGames, runId, type Player } from "./players-world";
import { makeCoachAnswer } from "./coach-answer.fixture";

const url = process.env.TEST_DATABASE_URL;
if (url) process.env.DATABASE_URL = url;

const CREDS = { accessKeyId: `AKTEST${randomBytes(6).toString("hex")}`, secretAccessKey: randomBytes(24).toString("base64") };
const MEDIA = "https://media.example.test";
const ENV_NAMES = [
  "R2_ACCOUNT_ID",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
  "R2_BUCKET",
  "R2_ENDPOINT",
  "NEXT_PUBLIC_MEDIA_URL",
  "NEXT_PUBLIC_APP_ENV",
  "ALLOW_TEST_HOOKS",
  "FLAGS_OVERRIDE",
  "VERCEL",
] as const;

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** A real, decodable grayscale PNG of side² pixels (the client's output is a 512 px image). */
function png(side: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(side, 0);
  ihdr.writeUInt32BE(side, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  const raw = Buffer.alloc((side + 1) * side);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) raw[y * (side + 1) + 1 + x] = (x * 7 + y * 3) & 0xff;
  return Buffer.concat([PNG_SIG, chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

type Call = { res: Response; text: string; json: Record<string, unknown> };
type AdminEvent = { action: string; entity: string; fields: string[]; ok: boolean; distinctId: string };

describe("P12 admin routes: contract (Postgres + S3 fake)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db!: PrismaClient;
  const run = runId();
  // Unique per run: the full-move counter makes the FEN string (the unique key) new for every run.
  const moveNo = 200 + Math.floor(Math.random() * 9000);
  const fenA = `4k3/8/8/8/8/8/4P3/4K3 w - - 0 ${moveNo}`;
  const fenB = `4k3/8/8/8/3p4/8/4P3/4K3 b - - 0 ${moveNo}`;
  let admin!: Player;
  let admin2!: Player;
  let member!: Player;
  let cheat!: Player;
  let witness!: Player;
  let s3!: S3Fake;
  let flagOn = true;
  let reverified = true;
  const saved = new Map<string, string | undefined>();
  const restores: (() => void)[] = [];
  const events: AdminEvent[] = [];
  const purged: string[] = [];
  const playerPurges: string[] = [];
  const positionRefs: string[] = [];
  const legendRefs: string[] = [];
  const H: Record<string, RouteHandler> = {};
  let recordedClerk!: () => readonly { action: string; userRef: string }[];

  before(async () => {
    for (const n of ENV_NAMES) saved.set(n, process.env[n]);
    s3 = await startS3Fake(CREDS);
    for (const n of ["VERCEL"] as const) delete process.env[n];
    Object.assign(process.env, {
      R2_ACCOUNT_ID: "p12testaccount",
      R2_ACCESS_KEY_ID: CREDS.accessKeyId,
      R2_SECRET_ACCESS_KEY: CREDS.secretAccessKey,
      R2_BUCKET: "media-test",
      R2_ENDPOINT: s3.url,
      NEXT_PUBLIC_MEDIA_URL: MEDIA,
      NEXT_PUBLIC_APP_ENV: "test",
      ALLOW_TEST_HOOKS: "1",
      // The players' report route (P10's SYS-6 branches) reads account-v3 the production way.
      FLAGS_OVERRIDE: "account-v3:on",
    });
    db = new PrismaClient();
    admin = await makePlayer(db, "ad", run);
    admin2 = await makePlayer(db, "ae", run);
    member = await makePlayer(db, "am", run);
    cheat = await makePlayer(db, "ac", run);
    witness = await makePlayer(db, "aw", run);
    // Local admins of this test only (the DB role is what every admin check reads).
    await db.$executeRaw(Prisma.sql`UPDATE users SET role = 'ADMIN'::"Role" WHERE id IN (${admin.id}, ${admin2.id})`);
    await playGames(db, member, cheat, { count: 2 });
    await playGames(db, witness, cheat, { count: 1, skip: 2 });

    const [gate, deletion, actionMod, catalog, profile, users] = await Promise.all([
      import("@/lib/auth/require-admin-page"),
      import("@/lib/services/account-deletion"),
      import("@/lib/admin/admin-action.server"),
      import("@/lib/catalog/revalidate"),
      import("@/lib/services/profile"),
      import("@/lib/services/admin/users"),
    ]);
    restores.push(gate.setAdminV3Flag(async () => flagOn));
    restores.push(deletion.setReverificationCheck(async () => reverified));
    restores.push(actionMod.setAdminActionSink((props, distinctId) => void events.push({ ...props, fields: [...props.fields], distinctId })));
    restores.push(catalog.setRevalidateDeps({ revalidate: (tag) => void purged.push(tag), report: () => undefined }));
    restores.push(profile.setPlayerPurger({ page: (tag) => void playerPurges.push(`page:${tag}`), cdn: async (tag) => void playerPurges.push(`cdn:${tag}`) }));
    recordedClerk = users.recordedClerkModeration;

    H.metrics = (await import("@/app/api/admin/metrics/route")).GET as RouteHandler;
    H.health = (await import("@/app/api/admin/health/route")).GET as RouteHandler;
    H.activity = (await import("@/app/api/admin/activity/route")).GET as RouteHandler;
    const positions = await import("@/app/api/admin/positions/route");
    H.positionsList = positions.GET as RouteHandler;
    H.positionsCreate = positions.POST as RouteHandler;
    const position = await import("@/app/api/admin/positions/[slug]/route");
    H.positionsUpdate = position.PATCH as RouteHandler;
    H.positionsArchive = position.DELETE as RouteHandler;
    const legends = await import("@/app/api/admin/legends/route");
    H.legendsList = legends.GET as RouteHandler;
    H.legendsCreate = legends.POST as RouteHandler;
    H.legendsUpdate = (await import("@/app/api/admin/legends/[ref]/route")).PATCH as RouteHandler;
    H.uploads = (await import("@/app/api/admin/uploads/route")).POST as RouteHandler;
    H.reportsList = (await import("@/app/api/admin/reports/route")).GET as RouteHandler;
    H.reportsResolve = (await import("@/app/api/admin/reports/[ref]/resolve/route")).POST as RouteHandler;
    H.suspend = (await import("@/app/api/admin/users/[ref]/suspend/route")).POST as RouteHandler;
    H.rename = (await import("@/app/api/admin/users/[ref]/rename/route")).POST as RouteHandler;
    H.report = (await import("@/app/api/reports/route")).POST as RouteHandler;
    H.takeDown = (await import("@/app/api/admin/shares/[code]/take-down/route")).POST as RouteHandler;
    H.sharedPosition = (await import("@/app/api/shared-positions/[code]/route")).GET as RouteHandler;
    H.clearProfile = (await import("@/app/api/admin/users/[ref]/clear-profile/route")).POST as RouteHandler;
  });

  after(async () => {
    for (const r of restores.reverse()) r();
    const ids = [admin, admin2, member, cheat, witness].filter(Boolean).map((p) => p.id);
    if (positionRefs.length) await db.$executeRaw(Prisma.sql`DELETE FROM chess_positions WHERE "referenceId" = ANY(${positionRefs}::text[])`);
    if (legendRefs.length) await db.$executeRaw(Prisma.sql`DELETE FROM legends WHERE "referenceId" = ANY(${legendRefs}::text[])`);
    if (ids.length) await db.$executeRaw(Prisma.sql`DELETE FROM audit_logs WHERE "actorUserId" = ANY(${ids}::bigint[])`);
    await cleanPlayers(db, [admin, admin2, member, cheat, witness].filter(Boolean));
    await db.$disconnect();
    await s3.close();
    for (const [n, v] of saved) {
      if (v === undefined) delete process.env[n];
      else process.env[n] = v;
    }
  });

  const asAdmin = (p: Player = admin): Viewer => viewerFixture({ id: p.id, ref: p.ref, role: "admin", user: { name: p.name } });
  const asMember = (p: Player = member): Viewer => viewerFixture({ id: p.id, ref: p.ref, user: { name: p.name } });

  async function call(
    handler: RouteHandler,
    method: string,
    path: string,
    viewer: Viewer | null,
    opts: { body?: unknown; headers?: Record<string, string>; params?: Record<string, string> } = {},
  ): Promise<Call> {
    const t = installTestDeps({ env: { ROUTE_VALIDATE_RESPONSES: "1" }, userId: viewer ? `user_${viewer.ref}` : null, viewer, clock: Date.now() });
    try {
      const headers: Record<string, string> = { ...(opts.body !== undefined ? { "content-type": "application/json" } : {}), ...opts.headers };
      const res = await handler(
        request(path, { method, headers, ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}) }),
        noParams(opts.params ?? {}),
      );
      const text = await res.text();
      for (const task of t.recorded.afterTasks) await task();
      let json: Record<string, unknown> = {};
      try {
        json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      } catch {
        json = {};
      }
      return { res, text, json };
    } finally {
      t.restore();
    }
  }

  function errorOf(r: Call, status: number, code: string) {
    assert.equal(r.res.status, status, r.text);
    const body = ErrorEnvelope.parse(r.json);
    assert.equal(body.error.code, code, r.text);
    return body.error;
  }

  const auditRows = (action: string, targetId: string) =>
    db.$queryRaw<{ category: string; actorKind: string; actorUserId: bigint | null; meta: Record<string, unknown> }[]>(Prisma.sql`
      SELECT category::text AS category, "actorKind"::text AS "actorKind", "actorUserId", meta
        FROM audit_logs WHERE action = ${action} AND "targetId" = ${targetId} ORDER BY id`);

  /** One audit row by the admin, one admin_action { ok: true } with field names only, and the tag purge. */
  async function assertWrite(action: string, targetId: string, entity: string, tags: readonly string[]) {
    const rows = await auditRows(action, targetId);
    assert.equal(rows.length, 1, `${action}: one audit row`);
    assert.equal(rows[0]!.actorKind, "ADMIN");
    assert.equal(rows[0]!.actorUserId, admin.id);
    assert.ok(!JSON.stringify(rows[0]!.meta).includes("@"), "no email in the audit meta");
    const ev = events.filter((e) => e.action === action);
    assert.ok(ev.length >= 1, `${action}: admin_action sent`);
    const last = ev[ev.length - 1]!;
    assert.equal(last.ok, true);
    assert.equal(last.entity, entity);
    assert.equal(last.distinctId, admin.ref);
    for (const f of last.fields) assert.match(f, /^[a-z][A-Za-z0-9]*$/, "field names only");
    for (const tag of ["admin:metrics", ...tags]) assert.ok(purged.includes(tag), `${action}: purged ${tag} (got ${purged.join(", ")})`);
  }

  it("authz: 401 signed out, 403 for a member, 404 with admin-v3 off", async () => {
    const someRef = "cnotarealrow0000000000000000";
    const cases: [string, RouteHandler, string, string, { body?: unknown; params?: Record<string, string> }, boolean][] = [
      ["ADM-1", H.metrics!, "GET", "/api/admin/metrics", {}, true],
      ["ADM-11", H.health!, "GET", "/api/admin/health", {}, true],
      ["ADM-2", H.activity!, "GET", "/api/admin/activity", {}, true],
      ["ADM-3a", H.positionsList!, "GET", "/api/admin/positions", {}, true],
      ["ADM-3b", H.positionsCreate!, "POST", "/api/admin/positions", { body: {} }, true],
      ["ADM-4a", H.positionsUpdate!, "PATCH", `/api/admin/positions/${someRef}`, { body: { blurb: "x" }, params: { slug: someRef } }, true],
      ["ADM-4b", H.positionsArchive!, "DELETE", `/api/admin/positions/${someRef}`, { params: { slug: someRef } }, true],
      ["ADM-6a (P8)", H.legendsList!, "GET", "/api/admin/legends", {}, false],
      ["ADM-6b", H.legendsCreate!, "POST", "/api/admin/legends", { body: { name: "Nobody Here", era: "Modern", bio: "x" } }, true],
      ["ADM-7", H.legendsUpdate!, "PATCH", `/api/admin/legends/${someRef}`, { body: { bio: "x" }, params: { ref: someRef } }, true],
      [
        "ADM-9",
        H.uploads!,
        "POST",
        "/api/admin/uploads",
        { body: { kind: "legend-portrait", legendRef: someRef, contentType: "image/jpeg", bytes: 1000, width: 512, height: 512 } },
        true,
      ],
      ["ADM-12", H.reportsList!, "GET", "/api/admin/reports?status=open", {}, true],
      ["ADM-13", H.reportsResolve!, "POST", `/api/admin/reports/${someRef}/resolve`, { body: { action: "dismiss" }, params: { ref: someRef } }, true],
      ["ADM-14", H.suspend!, "POST", `/api/admin/users/${someRef}/suspend`, { body: { suspended: true, reason: "x" }, params: { ref: someRef } }, true],
      ["ADM-15", H.rename!, "POST", `/api/admin/users/${someRef}/rename`, { body: { username: "quiet_rook" }, params: { ref: someRef } }, true],
      ["take-down", H.takeDown!, "POST", "/api/admin/shares/8kq2xh4m/take-down", { params: { code: "8kq2xh4m" } }, true],
      ["clear-profile", H.clearProfile!, "POST", `/api/admin/users/${someRef}/clear-profile`, { body: { fields: ["bio"] }, params: { ref: someRef } }, true],
    ];
    for (const [id, handler, method, path, opts, gated] of cases) {
      const anon = await call(handler, method, path, null, opts);
      errorOf(anon, 401, "unauthorized");
      assert.equal(anon.res.headers.get("cache-control"), "private, no-store", `${id} no-store`);
      const m = await call(handler, method, path, asMember(), opts);
      errorOf(m, 403, "forbidden");
      if (gated) {
        flagOn = false;
        try {
          errorOf(await call(handler, method, path, asAdmin(), opts), 404, "not_found");
        } finally {
          flagOn = true;
        }
      }
    }
    assert.equal(events.length, 0, "no admin_action for a refused request");
  });

  it("ADM-3b/4a/4b positions: FEN copy, fen_taken, If-Match, publish into P8's list, archive out of it", async () => {
    const { buildPositionsVolume } = await import("@/lib/data/catalog/volumes");
    const { rawDb } = await import("@/lib/games/snapshot.server");
    // A draft from the start position (N on the board): DRAFT, inactive, White to move.
    const draft = await call(H.positionsCreate!, "POST", "/api/admin/positions", asAdmin(), { body: {} });
    assert.equal(draft.res.status, 201, draft.text);
    const d = ok(AdminPositionRow).parse(draft.json).data;
    positionRefs.push(d.ref);
    assert.equal(d.status, "draft");
    assert.equal(d.sideToMove, "w");
    assert.match(d.fen, /^rnbqkbnr\/pppppppp\/8\/8\/8\/8\/PPPPPPPP\/RNBQKBNR w KQkq - 0 \d+$/);
    await assertWrite("admin.position_created", d.ref, "position", []);

    // The board's broken FEN: the exact copy, 422 illegal_position, the rule in details.
    const bad = await call(H.positionsCreate!, "POST", "/api/admin/positions", asAdmin(), { body: { fen: BROKEN_FEN, title: `Broken ${run}` } });
    const e = errorOf(bad, 422, "illegal_position");
    assert.equal(e.message, "Not a legal FEN: rank 2 has 9 squares. Each rank needs exactly 8.");
    assert.equal((e.details as { rule?: string }).rule, "rank_squares");
    const noKing = await call(H.positionsCreate!, "POST", "/api/admin/positions", asAdmin(), { body: { fen: "8/8/8/8/8/8/8/4K3 w - - 0 1" } });
    assert.equal(errorOf(noKing, 422, "illegal_position").message, "Not a legal FEN: each side needs exactly one king.");

    // A published position with a legend on White: a slug, PUBLISHED + active, in P8's public list.
    const legend = await call(H.legendsCreate!, "POST", "/api/admin/legends", asAdmin(), {
      body: { name: `Hero ${run}`, era: "Modern Era", style: "Attacking", bio: "A legend made by the admin contract test." },
    });
    assert.equal(legend.res.status, 201, legend.text);
    const hero = ok(AdminLegendRow).parse(legend.json).data;
    legendRefs.push(hero.ref);
    const title = `Contract Classic ${run}`;
    const pub = await call(H.positionsCreate!, "POST", "/api/admin/positions", asAdmin(), {
      body: { fen: fenA, title, legendRef: hero.ref, heroSide: "w", year: 1956, blurb: "White to play and win.", status: "published" },
    });
    assert.equal(pub.res.status, 201, pub.text);
    const p = ok(AdminPositionRow).parse(pub.json).data;
    positionRefs.push(p.ref);
    assert.equal(p.status, "published");
    assert.ok(p.slug, "a published position gets its public slug");
    assert.deepEqual(p.legend && { ref: p.legend.ref, side: p.legend.side }, { ref: hero.ref, side: "w" });
    await assertWrite("admin.position_created", p.ref, "position", [`position:${p.slug}`]);
    const stored = await db.$queryRaw<{ status: string; isActive: boolean; sideToMove: string; whitePlayerId: bigint | null; heroSide: string | null }[]>(Prisma.sql`
      SELECT p.status::text AS status, p."isActive", p."sideToMove", p."whitePlayerId", p."heroSide"
        FROM chess_positions p WHERE p."referenceId" = ${p.ref}`);
    assert.equal(stored[0]!.status, "PUBLISHED");
    assert.equal(stored[0]!.isActive, true);
    assert.equal(stored[0]!.heroSide, "w");
    assert.ok(stored[0]!.whitePlayerId !== null, "the hero side's legend link");
    assert.ok((await buildPositionsVolume(rawDb(db))).some((r) => r.ref === p.ref), "in P8's public list");

    // The same FEN again: 409 fen_taken with the existing row's ref and title (and the field copy).
    const dup = await call(H.positionsCreate!, "POST", "/api/admin/positions", asAdmin(), { body: { fen: fenA } });
    const de = errorOf(dup, 409, "conflict");
    assert.deepEqual(de.details, { reason: "fen_taken", ref: p.ref, title });
    assert.equal(de.message, `This position already exists: ${title}.`);

    // PATCH: no If-Match → 412; a stale one → 412; the current one → 200 with a newer version.
    const path = `/api/admin/positions/${p.ref}`;
    errorOf(await call(H.positionsUpdate!, "PATCH", path, asAdmin(), { body: { blurb: "Edited." }, params: { slug: p.ref } }), 412, "precondition_failed");
    errorOf(
      await call(H.positionsUpdate!, "PATCH", path, asAdmin(), { body: { blurb: "Edited." }, params: { slug: p.ref }, headers: { "if-match": `"${p.version - 1}"` } }),
      412,
      "precondition_failed",
    );
    const badFen = await call(H.positionsUpdate!, "PATCH", path, asAdmin(), {
      body: { fen: "4k3/8/8/8/8/8/8/4K2 w - - 0 1" },
      params: { slug: p.ref },
      headers: { "if-match": `"${p.version}"` },
    });
    assert.equal(errorOf(badFen, 422, "illegal_position").message, "Not a legal FEN: rank 1 has 7 squares. Each rank needs exactly 8.");
    const edited = await call(H.positionsUpdate!, "PATCH", path, asAdmin(), {
      body: { blurb: "Edited by the contract test." },
      params: { slug: p.ref },
      headers: { "if-match": `"${p.version}"` },
    });
    assert.equal(edited.res.status, 200, edited.text);
    const p2 = ok(AdminPositionRow).parse(edited.json).data;
    assert.equal(p2.blurb, "Edited by the contract test.");
    assert.ok(p2.version > p.version, "the version moves on");
    await assertWrite("admin.position_updated", p.ref, "position", [`position:${p.slug}`, `legend:${hero.slug}`]);
    const updatedMeta = (await auditRows("admin.position_updated", p.ref))[0]!.meta;
    assert.deepEqual(updatedMeta.fields, ["blurb"]);
    // The old version is stale now.
    errorOf(
      await call(H.positionsUpdate!, "PATCH", path, asAdmin(), { body: { blurb: "Again." }, params: { slug: p.ref }, headers: { "if-match": `"${p.version}"` } }),
      412,
      "precondition_failed",
    );
    // A FEN another row holds → 409 on PATCH too.
    const second = await call(H.positionsCreate!, "POST", "/api/admin/positions", asAdmin(), { body: { fen: fenB, title: `Second ${run}` } });
    assert.equal(second.res.status, 201, second.text);
    const s = ok(AdminPositionRow).parse(second.json).data;
    positionRefs.push(s.ref);
    assert.equal(s.sideToMove, "b", "the side to move comes from the FEN");
    const clash = await call(H.positionsUpdate!, "PATCH", `/api/admin/positions/${s.ref}`, asAdmin(), {
      body: { fen: fenA },
      params: { slug: s.ref },
      headers: { "if-match": `"${s.version}"` },
    });
    assert.equal((errorOf(clash, 409, "conflict").details as { reason: string; ref: string }).ref, p.ref);

    // Archive: reverification first, then ARCHIVED + isActive=false, out of P8's public list.
    reverified = false;
    try {
      const stepUp = errorOf(await call(H.positionsArchive!, "DELETE", path, asAdmin(), { params: { slug: p.ref } }), 403, "reverification_required");
      assert.equal(stepUp.message, "Confirm it's you to archive this position.", "fix-r17 F1: the action's own message");
    } finally {
      reverified = true;
    }
    const archived = await call(H.positionsArchive!, "DELETE", path, asAdmin(), { params: { slug: p.ref } });
    assert.equal(archived.res.status, 204, archived.text);
    const after = await db.$queryRaw<{ status: string; isActive: boolean }[]>(Prisma.sql`
      SELECT status::text AS status, "isActive" FROM chess_positions WHERE "referenceId" = ${p.ref}`);
    assert.deepEqual(after[0], { status: "ARCHIVED", isActive: false });
    assert.ok(!(await buildPositionsVolume(rawDb(db))).some((r) => r.ref === p.ref), "archived: gone from P8's public list");
    await assertWrite("admin.position_archived", p.ref, "position", [`position:${p.slug}`]);
    errorOf(await call(H.positionsArchive!, "DELETE", `/api/admin/positions/cmissing000000000000000000`, asAdmin(), { params: { slug: "cmissing000000000000000000" } }), 404, "not_found");
  });

  it("ADM-3a: search, status filter, keyset pages with meta.total on page 1 only", async () => {
    const q = encodeURIComponent(run);
    const all = await call(H.positionsList!, "GET", `/api/admin/positions?q=${q}`, asAdmin());
    assert.equal(all.res.status, 200, all.text);
    const rows = ok(AdminPositionsData).parse(all.json).data;
    const meta = all.json.meta as { total?: number; nextCursor: string | null };
    assert.ok(rows.length >= 2, "this run's titled positions");
    assert.equal(meta.total, rows.length);
    const archived = await call(H.positionsList!, "GET", `/api/admin/positions?q=${q}&status=archived`, asAdmin());
    assert.ok(ok(AdminPositionsData).parse(archived.json).data.every((r) => r.status === "archived"));
    assert.ok(ok(AdminPositionsData).parse(archived.json).data.length >= 1);
    const page1 = await call(H.positionsList!, "GET", `/api/admin/positions?q=${q}&limit=1`, asAdmin());
    const m1 = page1.json.meta as { total?: number; nextCursor: string | null };
    assert.equal(ok(AdminPositionsData).parse(page1.json).data.length, 1);
    assert.equal(m1.total, rows.length);
    assert.ok(m1.nextCursor, "a next page");
    const page2 = await call(H.positionsList!, "GET", `/api/admin/positions?q=${q}&limit=1&cursor=${encodeURIComponent(m1.nextCursor!)}`, asAdmin());
    const m2 = page2.json.meta as { total?: number; nextCursor: string | null };
    assert.equal(m2.total, undefined, "no total after page 1");
    const r1 = ok(AdminPositionsData).parse(page1.json).data[0]!;
    const r2 = ok(AdminPositionsData).parse(page2.json).data[0]!;
    assert.notEqual(r1.ref, r2.ref);
    // The heavy columns never leave the server.
    assert.ok(!page1.text.includes("explanation") && !page1.text.includes("pgn"));
  });

  it("ADM-6a/6b/7/9 legends: P8's rows carry the version, name_taken, If-Match, the portrait upload and its checks", async () => {
    const created = await call(H.legendsCreate!, "POST", "/api/admin/legends", asAdmin(), {
      body: { name: `Portrait Legend ${run}`, era: "Romantic Era", bio: "Bio before the edit." },
    });
    assert.equal(created.res.status, 201, created.text);
    const l = ok(AdminLegendRow).parse(created.json).data;
    legendRefs.push(l.ref);
    assert.equal(l.isVisible, false, "a new legend starts hidden");
    assert.equal(l.profilePhotoUrl, null);
    await assertWrite("admin.legend_created", l.ref, "legend", [`legend:${l.slug}`]);
    const taken = await call(H.legendsCreate!, "POST", "/api/admin/legends", asAdmin(), { body: { name: `Portrait Legend ${run}`, era: "Modern Era", bio: "x" } });
    const te = errorOf(taken, 409, "conflict");
    assert.equal((te.details as { reason: string }).reason, "name_taken");

    // P8's GET: the editor's version and the portrait columns (the route validates its response in strict mode).
    const list = await call(H.legendsList!, "GET", "/api/admin/legends?limit=100", asAdmin());
    assert.equal(list.res.status, 200, list.text);
    const mine = (list.json.data as { referenceId: string; version: number; portraitSource: unknown; portraitLicence: unknown }[]).find(
      (r) => r.referenceId === l.ref,
    );
    if (mine) {
      assert.equal(mine.version, l.version);
      assert.equal(mine.portraitSource, null);
      assert.equal(mine.portraitLicence, null);
    } else {
      // More than 100 legends: page on by cursor until the row shows up.
      let cursor = (list.json.meta as { nextCursor: string | null }).nextCursor;
      let found: { version: number } | undefined;
      while (cursor && !found) {
        const next = await call(H.legendsList!, "GET", `/api/admin/legends?limit=100&cursor=${encodeURIComponent(cursor)}`, asAdmin());
        found = (next.json.data as { referenceId: string; version: number }[]).find((r) => r.referenceId === l.ref);
        cursor = (next.json.meta as { nextCursor: string | null }).nextCursor;
      }
      assert.equal(found?.version, l.version);
    }

    const path = `/api/admin/legends/${l.ref}`;
    errorOf(await call(H.legendsUpdate!, "PATCH", path, asAdmin(), { body: { bio: "New bio." }, params: { ref: l.ref } }), 412, "precondition_failed");
    const bio = await call(H.legendsUpdate!, "PATCH", path, asAdmin(), { body: { bio: "A sharper bio." }, params: { ref: l.ref }, headers: { "if-match": `"${l.version}"` } });
    assert.equal(bio.res.status, 200, bio.text);
    const l2 = ok(AdminLegendRow).parse(bio.json).data;
    assert.equal(l2.bio, "A sharper bio.");
    await assertWrite("admin.legend_updated", l.ref, "legend", [`legend:${l.slug}`]);

    // ADM-9: wrong type, non-square, unknown legend refused; a good request is signed over type and length.
    const up = (body: Record<string, unknown>) => call(H.uploads!, "POST", "/api/admin/uploads", asAdmin(), { body });
    const image = png(512);
    const good = { kind: "legend-portrait", legendRef: l.ref, contentType: "image/png", bytes: image.length, width: 512, height: 512 };
    errorOf(await up({ ...good, contentType: "image/gif" }), 400, "validation_failed");
    const nonSquare = errorOf(await up({ ...good, width: 512, height: 600 }), 400, "validation_failed");
    assert.match(JSON.stringify(nonSquare), /Use a square image at least 512 px wide\./);
    errorOf(await up({ ...good, legendRef: "cmissing000000000000000000" }), 404, "not_found");
    const ticketRes = await up(good);
    assert.equal(ticketRes.res.status, 200, ticketRes.text);
    const ticket = ok(UploadTicket).parse(ticketRes.json).data;
    const signed = new URL(ticket.uploadUrl).searchParams.get("X-Amz-SignedHeaders") ?? "";
    assert.ok(signed.split(";").includes("content-type") && signed.split(";").includes("content-length"), `signed headers: ${signed}`);
    assert.ok(ticket.publicUrl.startsWith(`${MEDIA}/legends/${l.ref}/`), "under the legend's prefix");
    assert.equal(ticket.headers["content-length"], String(image.length));
    // A body of another length does not match the signature.
    const wrongLength = await fetch(ticket.uploadUrl, { method: "PUT", headers: { "content-type": "image/png" }, body: new Uint8Array(image.subarray(0, 1000)) });
    assert.notEqual(wrongLength.status, 200);
    const put = await fetch(ticket.uploadUrl, { method: "PUT", headers: { "content-type": "image/png" }, body: new Uint8Array(image) });
    assert.equal(put.status, 200, await put.text());

    // ADM-7's portrait checks: outside the prefix, an object that never arrived, a missing licence / source.
    const portrait = (body: Record<string, unknown>, version: number) =>
      call(H.legendsUpdate!, "PATCH", path, asAdmin(), { body, params: { ref: l.ref }, headers: { "if-match": `"${version}"` } });
    const outside = errorOf(
      await portrait({ profilePhotoUrl: `${MEDIA}/legends/cotherlegend000000000000000/${randomUUID()}.png`, portraitLicence: "public_domain", portraitSource: "https://example.org/p" }, l2.version),
      400,
      "validation_failed",
    );
    assert.deepEqual(outside.fields, { profilePhotoUrl: "Upload the portrait again: it is not this legend's file." });
    const missing = errorOf(
      await portrait({ profilePhotoUrl: `${MEDIA}/legends/${l.ref}/${randomUUID()}.png`, portraitLicence: "public_domain", portraitSource: "https://example.org/p" }, l2.version),
      400,
      "validation_failed",
    );
    assert.deepEqual(missing.fields, { profilePhotoUrl: "Upload the portrait again: the file did not arrive." });
    const noLicence = errorOf(await portrait({ profilePhotoUrl: ticket.publicUrl }, l2.version), 400, "validation_failed");
    assert.match(JSON.stringify(noLicence), /Pick the portrait's licence\./);
    const noSource = errorOf(await portrait({ profilePhotoUrl: ticket.publicUrl, portraitLicence: "cc_by" }, l2.version), 400, "validation_failed");
    assert.match(JSON.stringify(noSource), /Add where the portrait came from\./);
    const saved = await portrait({ profilePhotoUrl: ticket.publicUrl, portraitLicence: "public_domain", portraitSource: "https://commons.wikimedia.org/wiki/File:Example.png" }, l2.version);
    assert.equal(saved.res.status, 200, saved.text);
    const l3 = ok(AdminLegendRow).parse(saved.json).data;
    assert.equal(l3.profilePhotoUrl, ticket.publicUrl);
    assert.equal(l3.portraitLicence, "public_domain");
    const audit = (await auditRows("admin.legend_portrait_replaced", l.ref))[0]!;
    assert.equal(audit.meta.licence, "public_domain");
    await assertWrite("admin.legend_portrait_replaced", l.ref, "legend", [`legend:${l.slug}`]);
    const credit = await db.$queryRaw<{ portraitCredit: string | null }[]>(Prisma.sql`SELECT "portraitCredit" FROM legends WHERE "referenceId" = ${l.ref}`);
    assert.ok(credit[0]!.portraitCredit, "the public credit is written from the licence and source");
    assert.equal(s3.objects.get(`media-test${new URL(ticket.publicUrl).pathname}`)?.body.length, image.length, "the object in the bucket");
  });

  it("ADM-12/13 reports: rows from the players' report route, per tab, resolved once", async () => {
    // Reports written by the product's own route (P10's SYS-6 user and game branches).
    const report = async (who: Player, body: Record<string, unknown>) => {
      const t = installTestDeps({ env: { ROUTE_VALIDATE_RESPONSES: "1" }, userId: `user_${who.ref}`, viewer: asMember(who), clock: Date.now() });
      try {
        const res = await H.report!(
          request("/api/reports", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", "idempotency-key": randomUUID() } }),
          noParams(),
        );
        const text = await res.text();
        assert.equal(res.status, 201, text);
        return (JSON.parse(text) as { data: { ref: string } }).data.ref;
      } finally {
        t.restore();
      }
    };
    const userReport = await report(member, { targetType: "user", targetRef: cheat.ref, reason: "cheating", note: "Engine-like accuracy in both games." });
    const gameReport = await report(witness, { targetType: "game", targetRef: (await witnessGame()).ref, reportedUserRef: cheat.ref, reason: "abuse" });

    const open = await call(H.reportsList!, "GET", "/api/admin/reports?status=open&limit=100", asAdmin());
    assert.equal(open.res.status, 200, open.text);
    const openRows = ok(AdminReportsData).parse(open.json).data;
    const u = openRows.find((r) => r.ref === userReport);
    const g = openRows.find((r) => r.ref === gameReport);
    assert.ok(u && g, "both open reports listed");
    assert.equal(u.targetType, "user");
    assert.equal(u.targetRef, cheat.ref);
    assert.equal(u.note, "Engine-like accuracy in both games.");
    assert.equal(u.reporter?.ref, member.ref);
    assert.equal(g.targetType, "game");
    // A reported game is named by its players as the game row names them, never a truncated reference (verify-1-cycle-2 UI 7).
    const names = (await db.$queryRaw<{ w: string; b: string }[]>(Prisma.sql`SELECT "whiteName" AS w, "blackName" AS b FROM games WHERE "referenceId" = ${g.targetRef}`))[0]!;
    assert.equal(g.targetLabel, `${names.w} vs ${names.b}`);
    assert.ok(!g.targetLabel.includes(g.targetRef.slice(0, 10)));
    assert.ok(!open.text.includes("@"), "no email in the reports list");

    // docs/native R16: a reported coach answer shows its first words, so a moderator can judge it from the list.
    const { answerRef } = await makeCoachAnswer(db, member.id, `rep_${run}`, ["Your knight was loose.", "Defend it first."]);
    const answerReport = await report(member, { targetType: "coach_answer", targetRef: answerRef, reason: "wrong" });
    const withAnswer = ok(AdminReportsData).parse((await call(H.reportsList!, "GET", "/api/admin/reports?status=open&limit=100", asAdmin())).json).data;
    const c = withAnswer.find((r) => r.ref === answerReport)!;
    assert.equal(c.targetType, "coach_message");
    assert.equal(c.reason, "text_wrong");
    assert.equal(c.targetLabel, "Your knight was loose. Defend it first.");

    const resolve = (ref: string, action: "dismiss" | "actioned") =>
      call(H.reportsResolve!, "POST", `/api/admin/reports/${ref}/resolve`, asAdmin(), { body: { action }, params: { ref } });
    const dismissed = await resolve(userReport, "dismiss");
    assert.equal(dismissed.res.status, 200, dismissed.text);
    assert.equal(ok(ReportRow).parse(dismissed.json).data.status, "dismissed");
    await assertWrite("moderation.report_resolved", userReport, "report", []);
    assert.deepEqual((await auditRows("moderation.report_resolved", userReport))[0]!.meta, { action: "dismiss", targetType: "user" });
    const again = errorOf(await resolve(userReport, "actioned"), 409, "conflict");
    assert.equal((again.details as { reason: string }).reason, "already_resolved");
    const actioned = await resolve(gameReport, "actioned");
    assert.equal(ok(ReportRow).parse(actioned.json).data.status, "actioned");
    const stored = await db.$queryRaw<{ status: string; resolvedById: bigint | null; resolvedAt: Date | null }[]>(Prisma.sql`
      SELECT status::text AS status, "resolvedById", "resolvedAt" FROM reports WHERE "referenceId" = ${gameReport}`);
    assert.equal(stored[0]!.status, "ACTIONED");
    assert.equal(stored[0]!.resolvedById, admin.id);
    assert.ok(stored[0]!.resolvedAt);

    const tab = async (status: string) =>
      ok(AdminReportsData).parse((await call(H.reportsList!, "GET", `/api/admin/reports?status=${status}&limit=100`, asAdmin())).json).data.map((r) => r.ref);
    assert.ok((await tab("dismissed")).includes(userReport));
    assert.ok((await tab("actioned")).includes(gameReport));
    const nowOpen = await tab("open");
    assert.ok(!nowOpen.includes(userReport) && !nowOpen.includes(gameReport), "both left the Open tab");
    errorOf(await resolve("cmissing000000000000000000", "dismiss"), 404, "not_found");

    async function witnessGame(): Promise<{ ref: string }> {
      const rows = await db.$queryRaw<{ ref: string }[]>(Prisma.sql`
        SELECT g."referenceId" AS ref FROM games g
          JOIN game_players a ON a."gameId" = g.id AND a."userId" = ${witness.id}
          JOIN game_players b ON b."gameId" = g.id AND b."userId" = ${cheat.id}
         ORDER BY g.id LIMIT 1`);
      return rows[0]!;
    }
  });

  it("ADM-14 suspend: self, reverification, the flip, the recorded Clerk side, the last admin", async () => {
    const path = (ref: string) => `/api/admin/users/${ref}/suspend`;
    const suspend = (ref: string, suspended: boolean, viewer: Viewer = asAdmin()) =>
      call(H.suspend!, "POST", path(ref), viewer, { body: { suspended, reason: "Contract test." }, params: { ref } });

    // Self: 403 before any step-up is asked for.
    reverified = false;
    try {
      const self = errorOf(await suspend(admin.ref, true), 403, "forbidden");
      assert.equal((self.details as { reason: string }).reason, "self");
      assert.equal(self.message, "You can't suspend yourself.");
      assert.equal(errorOf(await suspend(cheat.ref, true), 403, "reverification_required").message, "Confirm it's you to suspend this member.");
    } finally {
      reverified = true;
    }
    const isActive = async (p: Player) =>
      (await db.$queryRaw<{ isActive: boolean }[]>(Prisma.sql`SELECT "isActive" FROM users WHERE id = ${p.id}`))[0]!.isActive;
    assert.equal(await isActive(cheat), true);

    const before = recordedClerk().length;
    const done = await suspend(cheat.ref, true);
    assert.equal(done.res.status, 200, done.text);
    assert.deepEqual(ok(SuspendUserData).parse(done.json).data, { ref: cheat.ref, suspended: true });
    assert.equal(await isActive(cheat), false);
    const calls = recordedClerk().slice(before);
    assert.deepEqual(
      calls.map((c) => [c.action, c.userRef]),
      [
        ["ban", cheat.ref],
        ["sync", cheat.ref],
      ],
      "the Clerk side is recorded, never called, outside a Vercel deployment",
    );
    assert.ok(playerPurges.includes(`page:player:${cheat.username.toLowerCase()}`), `profile purge (got ${playerPurges.join(", ")})`);
    await assertWrite("moderation.user_suspended", cheat.ref, "user", []);
    assert.deepEqual((await auditRows("moderation.user_suspended", cheat.ref))[0]!.meta, { suspended: true });
    const restored = await suspend(cheat.ref, false);
    assert.equal(restored.res.status, 200, restored.text);
    assert.equal(await isActive(cheat), true);
    assert.equal(recordedClerk().slice(before).filter((c) => c.action === "unban").length, 1);

    // The last active admin: admin2 is the only active ADMIN once the acting admin's own row went inactive
    // (demoted/suspended while their session was open). Other admins of the database are left alone: when any exist,
    // the same rule is checked through the service inside a transaction that is rolled back.
    const others = await db.$queryRaw<{ n: number }[]>(Prisma.sql`
      SELECT count(*)::int AS n FROM users WHERE role = 'ADMIN'::"Role" AND "isActive" AND id NOT IN (${admin.id}, ${admin2.id})`);
    await db.$executeRaw(Prisma.sql`UPDATE users SET "isActive" = false WHERE id = ${admin.id}`);
    try {
      if (others[0]!.n === 0) {
        const last = errorOf(await suspend(admin2.ref, true), 409, "conflict");
        assert.equal((last.details as { reason: string }).reason, "last_admin");
      } else {
        const { setUserSuspended } = await import("@/lib/services/admin/users");
        const { rawDb } = await import("@/lib/games/snapshot.server");
        const ROLLBACK = new Error("rollback");
        await assert.rejects(
          db.$transaction(async (tx) => {
            await tx.$executeRaw(Prisma.sql`UPDATE users SET "isActive" = false WHERE role = 'ADMIN'::"Role" AND id <> ${admin2.id}`);
            try {
              await setUserSuspended(rawDb(tx), { id: admin.id }, admin2.ref, true);
            } catch (err) {
              assert.equal((err as { details?: { reason?: string } }).details?.reason, "last_admin");
              throw ROLLBACK;
            }
            assert.fail("expected last_admin");
          }),
          (err) => err === ROLLBACK,
        );
      }
      assert.equal(await isActive(admin2), true, "the last admin stays active");
    } finally {
      await db.$executeRaw(Prisma.sql`UPDATE users SET "isActive" = true WHERE id = ${admin.id}`);
    }
    // With two active admins, one may suspend the other.
    const ok2 = await suspend(admin2.ref, true);
    assert.equal(ok2.res.status, 200, ok2.text);
    await suspend(admin2.ref, false);

    // Two admins suspending each other at once (verify-1 correctness finding 5): the second transaction waits for the
    // first one's commit (the suspension lock) and then counts with it, so the pair can never leave zero active admins.
    {
      const { setUserSuspended } = await import("@/lib/services/admin/users");
      const { rawDb } = await import("@/lib/games/snapshot.server");
      let releaseFirst!: () => void;
      const firstMayCommit = new Promise<void>((r) => (releaseFirst = r));
      let firstWrote!: () => void;
      const firstHolds = new Promise<void>((r) => (firstWrote = r));
      const order: string[] = [];
      const first = db.$transaction(
        async (tx) => {
          await setUserSuspended(rawDb(tx), { id: admin.id }, admin2.ref, true);
          order.push("first wrote");
          firstWrote();
          await firstMayCommit;
          order.push("first commits");
        },
        { timeout: 20_000 },
      );
      await firstHolds;
      const second = db
        .$transaction(
          async (tx) => {
            const othersNow = await tx.$queryRaw<{ n: number }[]>(Prisma.sql`
              SELECT count(*)::int AS n FROM users WHERE role = 'ADMIN'::"Role" AND "isActive" AND id NOT IN (${admin.id}, ${admin2.id})`);
            try {
              await setUserSuspended(rawDb(tx), { id: admin2.id }, admin.ref, true);
              order.push("second wrote");
              return { wrote: true, othersNow: othersNow[0]!.n };
            } catch (err) {
              order.push(`second refused ${(err as { details?: { reason?: string } }).details?.reason}`);
              return { wrote: false, othersNow: othersNow[0]!.n };
            }
          },
          { timeout: 20_000 },
        );
      await new Promise((r) => setTimeout(r, 400));
      assert.deepEqual(order, ["first wrote"], "the second suspension waits for the first transaction");
      releaseFirst();
      await first;
      const out = await second;
      try {
        assert.equal(order[1], "first commits");
        if (out.othersNow === 0) {
          assert.deepEqual(order.slice(2), ["second refused last_admin"], "no other admin: the second is the last-admin refusal");
        }
        // The pair never leaves zero active admins: when no other admin existed at the second's decision, one of the
        // two is still active. Counted over the pair only: other int files (same database, in parallel) create and
        // remove their own admins at any time, so a table-wide count raced them (REGRESSION-3: 0 after another file's
        // teardown removed the admin the second transaction had counted).
        const pair = await db.$queryRaw<{ n: number }[]>(
          Prisma.sql`SELECT count(*)::int AS n FROM users WHERE id IN (${admin.id}, ${admin2.id}) AND "isActive"`,
        );
        assert.ok(out.othersNow > 0 || pair[0]!.n >= 1, "at least one active admin remains");
      } finally {
        await db.$executeRaw(Prisma.sql`UPDATE users SET "isActive" = true WHERE id IN (${admin.id}, ${admin2.id})`);
      }
    }
    errorOf(await suspend("cmissing000000000000000000", true), 404, "not_found");
  });

  it("ADM-15 rename (verify-1 UI finding 13): P10's rules minus the cooldown, history kept, audit, purges; taken → 409", async () => {
    const path = (ref: string) => `/api/admin/users/${ref}/rename`;
    const rename = (ref: string, username: string) => call(H.rename!, "POST", path(ref), asAdmin(), { body: { username }, params: { ref } });
    const before = await db.$queryRaw<{ username: string; key: string; changedAt: Date | null }[]>(
      Prisma.sql`SELECT username, "usernameKey" AS key, "usernameChangedAt" AS "changedAt" FROM users WHERE id = ${cheat.id}`,
    );
    const fresh = `rn_${run}`.slice(0, 20);
    const purgesBefore = playerPurges.length;
    const done = await rename(cheat.ref, fresh);
    assert.equal(done.res.status, 200, done.text);
    assert.deepEqual(ok(RenameUserData).parse(done.json).data, { ref: cheat.ref, username: fresh });
    const after = await db.$queryRaw<{ username: string; key: string; changedAt: Date | null }[]>(
      Prisma.sql`SELECT username, "usernameKey" AS key, "usernameChangedAt" AS "changedAt" FROM users WHERE id = ${cheat.id}`,
    );
    assert.deepEqual([after[0]!.username, after[0]!.key], [fresh, fresh.toLowerCase()]);
    assert.equal(after[0]!.changedAt?.getTime() ?? null, before[0]!.changedAt?.getTime() ?? null, "the member's own cooldown is untouched");
    const hist = await db.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM username_history WHERE "oldKey" = ${before[0]!.key} AND "userId" = ${cheat.id}`);
    assert.equal(hist[0]!.n, 1, "the old handle is kept in the history");
    await assertWrite("moderation.user_renamed", cheat.ref, "user", []);
    const purged = playerPurges.slice(purgesBefore);
    for (const k of [before[0]!.key, fresh.toLowerCase()]) assert.ok(purged.includes(`page:player:${k}`), `purge ${k} (got ${purged.join(", ")})`);

    // Another member's handle → 409 username_taken; a malformed one → 400; an unknown member → 404.
    const taken = errorOf(await rename(cheat.ref, witness.username), 409, "conflict");
    assert.equal((taken.details as { reason: string }).reason, "username_taken");
    errorOf(await rename(cheat.ref, "no"), 400, "validation_failed");
    errorOf(await rename("cmissing000000000000000000", "quiet_rook_x"), 404, "not_found");

    // Back to the original handle (the member's own history row of it is replaced, A → B → A).
    const back = await rename(cheat.ref, before[0]!.username);
    assert.equal(back.res.status, 200, back.text);
  });

  it("clear-profile (docs/native 11 B13): the reported name, bio and photo go, once; audit names the fields only", async () => {
    const clear = (ref: string, fields: string[]) =>
      call(H.clearProfile!, "POST", `/api/admin/users/${ref}/clear-profile`, asAdmin(), { body: { fields }, params: { ref } });
    const read = async () =>
      (
        await db.$queryRaw<{ username: string; displayName: string | null; bio: string | null; photo: string | null; key: string | null }[]>(
          Prisma.sql`SELECT username, "displayName", bio, COALESCE("avatarUrl", "profilePictureUrl") AS photo, "avatarKey" AS key FROM users WHERE id = ${cheat.id}`,
        )
      )[0]!;
    await db.$executeRaw(Prisma.sql`UPDATE users SET "displayName" = 'Rude Name', bio = 'Rude text', "avatarUrl" = 'https://media.example.test/a.png',
      "profilePictureUrl" = 'https://img.example.test/b.png' WHERE id = ${cheat.id}`);
    const purgesBefore = playerPurges.length;

    // One field at a time: the rest stays.
    const bio = await clear(cheat.ref, ["bio"]);
    assert.equal(bio.res.status, 200, bio.text);
    assert.deepEqual(ok(ClearProfileData).parse(bio.json).data, { ref: cheat.ref, cleared: ["bio"] });
    let row = await read();
    assert.equal(row.bio, null);
    assert.equal(row.displayName, "Rude Name");
    await assertWrite("moderation.profile_cleared", cheat.ref, "user", []);
    assert.deepEqual((await auditRows("moderation.profile_cleared", cheat.ref))[0]!.meta, { fields: "bio" });
    assert.ok(playerPurges.length > purgesBefore, "the public profile is purged");

    const rest = await clear(cheat.ref, ["displayName", "bio", "avatar"]);
    assert.deepEqual(ok(ClearProfileData).parse(rest.json).data.cleared, ["displayName", "avatar"], "the empty bio is not listed again");
    row = await read();
    assert.equal(row.displayName, row.username, "the name is the username, never the sign-in provider's name");
    assert.equal(row.photo, null, "the provider's photo is gone too");

    // Nothing left: 200, no third audit row. Bad bodies and unknown members are refused.
    assert.deepEqual(ok(ClearProfileData).parse((await clear(cheat.ref, ["bio", "avatar"])).json).data.cleared, []);
    assert.equal((await auditRows("moderation.profile_cleared", cheat.ref)).length, 2);
    errorOf(await clear(cheat.ref, []), 400, "validation_failed");
    errorOf(await clear(cheat.ref, ["username"]), 400, "validation_failed");
    errorOf(await clear("cmissing000000000000000000", ["bio"]), 404, "not_found");
  });

  it("take-down: a reported shared position goes off for everybody, once in the audit log; its page is purged each time", async () => {
    const { createPositionShare } = await import("@repo/domain/shares/createPositionShare");
    const shares = await import("@/lib/data/shares.api");
    const { rawDb, rawTransaction } = await import("@/lib/games/snapshot.server");
    const purges: string[] = [];
    const restorePurger = shares.setPositionSharePurger({ page: (tag) => void purges.push(`page:${tag}`), cdn: async (tag) => void purges.push(`cdn:${tag}`) });
    try {
      const made = await createPositionShare(
        {
          owner: { id: cheat.id, displayName: cheat.username },
          source: { kind: "fen", fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2" },
          note: "Rude words here",
        },
        { db: rawDb(db), transaction: rawTransaction(db) },
      );
      const code = made.code;
      const open = () => call(H.sharedPosition!, "GET", `/api/shared-positions/${code}`, null, { params: { code } });
      const takeDown = (c: string) => call(H.takeDown!, "POST", `/api/admin/shares/${c}/take-down`, asAdmin(), { params: { code: c } });
      assert.equal((await open()).res.status, 200, "public before");

      const first = await takeDown(code);
      assert.equal(first.res.status, 200, first.text);
      assert.deepEqual(ok(TakeDownShareData).parse(first.json).data, { code, takenDown: true });
      errorOf(await open(), 410, "gone");
      assert.deepEqual(purges, [`page:share:${code}`, `cdn:share:${code}`]);
      await assertWrite("moderation.share_taken_down", code, "share", []);
      const audited = (await auditRows("moderation.share_taken_down", code))[0]!;
      assert.ok(!JSON.stringify(audited.meta ?? {}).includes("Rude"), "never the note");

      const again = await takeDown(code);
      assert.deepEqual(ok(TakeDownShareData).parse(again.json).data, { code, takenDown: false });
      assert.equal(purges.length, 4, "a purge that failed once is repeated");
      assert.equal((await auditRows("moderation.share_taken_down", code)).length, 1);

      // Not a shared position: an unknown code, and the code of a shared review (the same table).
      errorOf(await takeDown("zzzzzzzz"), 404, "not_found");
      await db.$executeRaw(Prisma.sql`UPDATE shares SET kind = 'REVIEW', "revokedAt" = NULL WHERE code = ${code}`);
      errorOf(await takeDown(code), 404, "not_found");
      errorOf(await takeDown("not-a-code"), 400, "validation_failed");
      await db.$executeRaw(Prisma.sql`DELETE FROM shares WHERE code = ${code}`);
    } finally {
      restorePurger();
    }
  });

  it("ADM-1 metrics and ADM-11 health: the contract on this database; Unknown without probes; the §8.9 rules", async () => {
    const m = await call(H.metrics!, "GET", "/api/admin/metrics", asAdmin());
    assert.equal(m.res.status, 200, m.text);
    const metrics = ok(AdminMetrics).parse(m.json).data;
    assert.ok(metrics.users.total >= 5, "this test's players");
    assert.ok(metrics.games.total >= 3, "this test's games (REPLAY, COMPLETED)");
    assert.ok(metrics.legends.needPortraits >= 1, "the Hero legend has no portrait");
    assert.ok(metrics.positions.drafts >= 1, "the start-position draft");

    // No socket / worker URL in this process: both probes answer Unknown, never an error.
    const unknown = await call(H.health!, "GET", "/api/admin/health", asAdmin());
    assert.equal(unknown.res.status, 200, unknown.text);
    const u = ok(AdminHealth).parse(unknown.json).data;
    assert.equal(u.socket.status, "unknown");
    assert.equal(u.analysis.status, "unknown");

    const { setHealthDeps } = await import("@/lib/data/admin/health");
    const checks: [Parameters<typeof setHealthDeps>[0], string, string][] = [
      [
        {
          socket: async () => ({ kind: "ok", body: metricsBody(40, 1_000, { study: 1, playing: 8, ended: 3 }) }),
          worker: async () => ({ kind: "ok", body: workerBody(2, 20) }),
          medianWaitSec: async () => 8,
        },
        "healthy",
        "normal",
      ],
      [
        { socket: async () => ({ kind: "ok", body: metricsBody(250, 1_000, {}) }), worker: async () => ({ kind: "ok", body: workerBody(9, 600) }), medianWaitSec: async () => 90 },
        "degraded",
        "busy",
      ],
      [{ socket: async () => ({ kind: "error" }), worker: async () => ({ kind: "error" }), medianWaitSec: async () => null }, "down", "backed_up"],
      [{ socket: async () => ({ kind: "timeout" }), worker: async () => ({ kind: "timeout" }), medianWaitSec: async () => null }, "unknown", "unknown"],
    ];
    for (const [deps, socket, analysis] of checks) {
      const restore = setHealthDeps(deps);
      try {
        const r = await call(H.health!, "GET", "/api/admin/health", asAdmin());
        const h = ok(AdminHealth).parse(r.json).data;
        assert.equal(h.socket.status, socket);
        assert.equal(h.analysis.status, analysis);
        if (socket === "healthy") {
          assert.equal(h.socket.gamesLive, 9, "study + playing");
          assert.equal(h.analysis.medianWaitSec, 8);
        }
      } finally {
        restore();
      }
    }

    // The socket's and the worker's /internal/metrics bodies (CT/socket/internal MetricsResponse, CT/internal/kick
    // WorkerMetricsResponse), as the real servers answer them.
    function metricsBody(p99: number, oldestMs: number, byPhase: Record<string, number>) {
      return { sockets: 12, games: { byPhase }, outbox: { depth: 0, oldestMs }, loopLag: { p50: p99 / 2, p99 }, rssMb: 180, restored: false, bootId: "boot-test" };
    }
    function workerBody(depth: number, oldestSec: number) {
      return {
        v: 1,
        workerId: "wk-test",
        bootId: "boot-test",
        version: "test",
        profile: "fake",
        uptimeSec: 100,
        draining: false,
        nextRunAt: null,
        lastDrainAt: null,
        lastHousekeepingAt: null,
        queue: { depth: { "80+": depth, "<80": 0 }, oldestSec: { "80+": oldestSec, "<80": 0 }, queueSeenAt: null },
        jobs: { done: {}, failed: {}, durationMsP50: {} },
        engine: { nps: null, restarts: 0 },
        cache: { hitsMemory: 0, hitsDisk: 0, misses: 0 },
        db: { statements: 0, retries: 0 },
        lagPauseMs: 0,
        emits: {},
      };
    }
  });

  it("ADM-2 activity: this run's writes, formatted, linked, with no email", async () => {
    const r = await call(H.activity!, "GET", "/api/admin/activity?limit=50", asAdmin());
    assert.equal(r.res.status, 200, r.text);
    const rows = ok(ActivityData).parse(r.json).data;
    assert.ok(!r.text.includes("@"), "no email anywhere in the feed");
    const msgs = rows.map((x) => x.message);
    assert.ok(msgs.some((m) => m === `“Contract Classic ${run}” archived`), msgs.join(" | "));
    assert.ok(msgs.some((m) => m === `Portrait Legend ${run} portrait replaced`), msgs.join(" | "));
    assert.ok(msgs.some((m) => m === `${cheat.username} suspended` || m === `${cheat.username} unsuspended`), msgs.join(" | "));
    const archivedRow = rows.find((x) => x.message === `“Contract Classic ${run}” archived`)!;
    assert.equal(archivedRow.kind, "positions");
    assert.match(archivedRow.href ?? "", /^\/admin\/positions\?selected=c[a-z0-9]+$/);
    // Category filter and keyset paging.
    const byCategory = await call(H.activity!, "GET", "/api/admin/activity?category=content&limit=2", asAdmin());
    assert.equal(byCategory.res.status, 200, byCategory.text);
    const legends = ok(ActivityData).parse(byCategory.json).data;
    assert.ok(legends.length >= 1 && legends.every((x) => x.kind === "legends" || x.kind === "positions"), "content: positions and legends");
    const p1 = await call(H.activity!, "GET", "/api/admin/activity?limit=2", asAdmin());
    assert.equal(p1.res.status, 200, p1.text);
    const cursor = (p1.json.meta as { nextCursor: string | null }).nextCursor;
    assert.ok(cursor);
    const p2 = await call(H.activity!, "GET", `/api/admin/activity?limit=2&cursor=${encodeURIComponent(cursor)}`, asAdmin());
    assert.equal(p2.res.status, 200, p2.text);
    const first = ok(ActivityData).parse(p1.json).data;
    const second = ok(ActivityData).parse(p2.json).data;
    assert.ok(second.length >= 1);
    assert.ok(Date.parse(second[0]!.at) <= Date.parse(first[first.length - 1]!.at), "older rows on the next page");
  });
});
