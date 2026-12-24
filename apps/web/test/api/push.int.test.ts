/**
 * ME-9a/b, ME-10a/b and ME-18 on a real Postgres (phase-10 plan §12.2 `push.test`, §7.1, §7.3): the routes run through
 * route() with the injected auth seam as `replay_app` (TEST_APP_DATABASE_URL), the `account-v3` gate evaluated for real
 * through the test-hook flag override, and the worker kick through its transport seam (signed, recorded).
 *
 *   flag off            every push route answers 404
 *   ME-9b               201 `{ id, nextReminderAt }` (the next 19:00 in the member's zone with mistakes_due push on);
 *                       the same endpoint from another member moves to the caller; `oldEndpoint` is replaced
 *   ME-9a               the caller's devices only, no endpoint URL (a 16-hex SHA-256 prefix instead)
 *   ME-10b              202 `{ notificationId }`: a TEST row for that device (`test:<subRef>:<minute>`, push PENDING) and
 *                       its NOTIFY_DISPATCH drain row, the worker kicked after the response with that runAt; a repeat in
 *                       the same minute answers the same notification; a disabled device → 409 subscription_disabled
 *   ME-10a              another member's device is 404; the own one is removed (204)
 *   push-devices        the native apps' tokens (docs/native R9): one row per install, 503 while NATIVE_APP_IDS is unset
 *   ME-18               a valid signed click sets clickedAt once; a bad signature changes nothing (always 204)
 *
 * Members are real `users` rows. Skipped unless TEST_DATABASE_URL is set. Loopback hosts only.
 */
import nodeModule from "node:module";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

const STUB = "data:text/javascript,export%20%7B%7D";
if (typeof nodeModule.registerHooks === "function") {
  nodeModule.registerHooks({
    resolve: (specifier, context, next) => (specifier === "server-only" ? { url: STUB, shortCircuit: true } : next(specifier, context)),
  });
} else {
  nodeModule.register(
    "data:text/javascript," +
      encodeURIComponent(`export async function resolve(s, c, n) { return s === "server-only" ? { url: ${JSON.stringify(STUB)}, shortCircuit: true } : n(s, c); }`),
  );
}

const TEST_URL = process.env.TEST_DATABASE_URL;
const APP_URL = process.env.TEST_APP_DATABASE_URL ?? TEST_URL;
const CLICK = `click-${"p".repeat(40)}`;

function assertLocal(url: string): void {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(host)) throw new Error(`refusing to run against ${host}: use a local Postgres`);
}

type Route = import("@/lib/api/route").RouteHandler;
type Member = { id: bigint; ref: string; name: string };
const run = `${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
let n = 0;

describe("ME-9/ME-10/ME-18 push subscriptions and clicks (Postgres)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let owner!: import("@repo/db").PrismaClient;
  let harness!: typeof import("../helpers/route-harness");
  let H!: { list: { GET: Route; POST: Route }; one: { DELETE: Route }; test: { POST: Route }; clicked: { POST: Route }; devices: { POST: Route; DELETE: Route } };
  let kicks: { url: string; body: unknown }[] = [];
  let restoreKick: (() => void) | null = null;
  const members: Member[] = [];
  const saved = { ...process.env };

  before(async () => {
    assertLocal(TEST_URL!);
    assertLocal(APP_URL!);
    process.env.DATABASE_URL = APP_URL;
    process.env.NEXT_PUBLIC_APP_ENV = "test";
    process.env.ALLOW_TEST_HOOKS = "1";
    process.env.FLAGS_OVERRIDE = "account-v3:on";
    process.env.PUSH_CLICK_SECRET = CLICK;
    process.env.ANALYSIS_WORKER_URL = "http://127.0.0.1:5999";
    process.env.INTERNAL_API_SECRET = `webwk:${randomBytes(32).toString("base64")}`;
    const db = await import("@repo/db");
    owner = new db.PrismaClient({ datasourceUrl: TEST_URL });
    harness = await import("../helpers/route-harness");
    H = {
      list: (await import("@/app/api/me/push-subscriptions/route")) as unknown as typeof H.list,
      one: (await import("@/app/api/me/push-subscriptions/[id]/route")) as unknown as typeof H.one,
      test: (await import("@/app/api/me/push-subscriptions/[id]/test/route")) as unknown as typeof H.test,
      clicked: (await import("@/app/api/push/clicked/route")) as unknown as typeof H.clicked,
      devices: (await import("@/app/api/me/push-devices/route")) as unknown as typeof H.devices,
    };
    const { setKickTransport } = await import("@/lib/services/analysis/kick");
    restoreKick = setKickTransport(async (url, init) => {
      kicks.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ draining: true, nextRunAt: null }), { status: 202 });
    });
  });

  after(async () => {
    restoreKick?.();
    if (members.length) await owner.$executeRawUnsafe(`DELETE FROM users WHERE id = ANY($1::bigint[])`, members.map((m) => m.id));
    await owner?.$disconnect();
    const { prisma } = await import("@/lib/prisma");
    await prisma.$disconnect();
    for (const k of ["DATABASE_URL", "NEXT_PUBLIC_APP_ENV", "ALLOW_TEST_HOOKS", "FLAGS_OVERRIDE", "PUSH_CLICK_SECRET", "ANALYSIS_WORKER_URL", "INTERNAL_API_SECRET"]) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  async function member(tz = "Asia/Kolkata"): Promise<Member> {
    n += 1;
    const ref = `c${run}${String(n).padStart(4, "0")}`.slice(0, 25).padEnd(25, "0");
    const name = `push_${n}`;
    const rows = await owner.$queryRawUnsafe<{ id: bigint }[]>(
      `INSERT INTO users ("referenceId", code, "googleId", email, name, "timeZone", "subscriptionStatus", "currentPeriodEnd", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, $6, 'active', (now() AT TIME ZONE 'UTC') + interval '20 days', (now() AT TIME ZONE 'UTC')) RETURNING id`,
      ref,
      `p10p${run}${n}`.slice(0, 20),
      `google-p10p-${run}-${n}`,
      `p10p-${run}-${n}@test.invalid`,
      name,
      tz,
    );
    const m = { id: rows[0]!.id, ref, name };
    members.push(m);
    return m;
  }

  async function call(
    route: Route,
    m: Member | null,
    path: string,
    init: { method: string; body?: unknown; raw?: string; params?: Record<string, string>; contentType?: string; appEnv?: string; env?: Record<string, string> } = { method: "GET" },
  ) {
    const viewer = m ? harness.viewerFixture({ id: m.id, ref: m.ref, user: { ref: m.ref, name: m.name } }) : null;
    const t = harness.installTestDeps({ userId: m ? `user_${m.ref}` : null, viewer, env: { ROUTE_VALIDATE_RESPONSES: "1", NEXT_PUBLIC_APP_ENV: init.appEnv ?? "test", ...init.env }, clock: Date.now() });
    try {
      const body = init.raw ?? (init.body === undefined ? undefined : JSON.stringify(init.body));
      const res = await route(harness.request(path, { method: init.method, headers: { "content-type": init.contentType ?? "application/json" }, body }), harness.noParams(init.params ?? {}));
      for (const task of t.recorded.afterTasks.splice(0)) await task();
      return res;
    } finally {
      t.restore();
    }
  }

  const sub = (tag: string) => ({
    endpoint: `https://push.example.test/${run}/${tag}`,
    keys: { p256dh: `BPk${randomBytes(30).toString("base64url")}`.slice(0, 87), auth: randomBytes(16).toString("base64url") },
    platform: "desktop",
  });

  it("flag off: every push route answers 404", async () => {
    const m = await member();
    process.env.FLAGS_OVERRIDE = "account-v3:off";
    try {
      assert.equal((await call(H.list.GET, m, "/api/me/push-subscriptions")).status, 404);
      assert.equal((await call(H.list.POST, m, "/api/me/push-subscriptions", { method: "POST", body: sub("off") })).status, 404);
      const rows = await owner.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM push_subscriptions WHERE "userId" = $1`, m.id);
      assert.equal(rows.length, 0);
    } finally {
      process.env.FLAGS_OVERRIDE = "account-v3:on";
    }
  });

  it("POST upserts by endpoint (201, nextReminderAt), moves an endpoint to the caller, replaces oldEndpoint; GET hides URLs", async () => {
    const a = await member("Asia/Kolkata");
    const b = await member("Europe/Berlin");
    const s1 = sub("one");
    const res = await call(H.list.POST, a, "/api/me/push-subscriptions", { method: "POST", body: s1 });
    assert.equal(res.status, 201, await res.clone().text());
    const created = (await res.json()).data as { id: string; nextReminderAt: string };
    const { nextLocalTime } = await import("@repo/domain/notify/zone");
    const expected = nextLocalTime("Asia/Kolkata", "19:00", new Date());
    assert.ok(Math.abs(Date.parse(created.nextReminderAt) - expected.getTime()) < 120_000, "the next 19:00 in Kolkata");

    // The same browser endpoint signs in as another member: it moves (keys refreshed, re-enabled).
    await owner.$executeRawUnsafe(`UPDATE push_subscriptions SET failures = 5, "disabledAt" = now() WHERE "referenceId" = $1`, created.id);
    const moved = await call(H.list.POST, b, "/api/me/push-subscriptions", { method: "POST", body: { ...s1, platform: "web" } });
    assert.equal(moved.status, 201);
    const rows = await owner.$queryRawUnsafe<{ userId: bigint; failures: number; disabledAt: Date | null }[]>(
      `SELECT "userId", failures, "disabledAt" FROM push_subscriptions WHERE endpoint = $1`,
      s1.endpoint,
    );
    assert.deepEqual(rows, [{ userId: b.id, failures: 0, disabledAt: null }]);
    const listA = (await (await call(H.list.GET, a, "/api/me/push-subscriptions")).json()).data as { items: unknown[] };
    assert.deepEqual(listA.items, []);

    // pushsubscriptionchange: the new endpoint replaces the old one.
    const s2 = sub("two");
    await call(H.list.POST, b, "/api/me/push-subscriptions", { method: "POST", body: { ...s2, oldEndpoint: s1.endpoint } });
    const listB = (await (await call(H.list.GET, b, "/api/me/push-subscriptions")).json()).data as { items: { endpointHash: string; platform: string; disabled: boolean }[] };
    assert.equal(listB.items.length, 1);
    assert.equal(listB.items[0]!.endpointHash, createHash("sha256").update(s2.endpoint).digest("hex").slice(0, 16));
    assert.ok(!JSON.stringify(listB).includes("push.example.test"), "no endpoint URL in the list");
  });

  it("POST refuses an endpoint that is not a push service (internal hosts, IP literals; test names and loopback in test builds only)", async () => {
    const m = await member();
    for (const appEnv of ["dev", "production"]) {
      for (const endpoint of [
        "https://169.254.169.254/opc/v1/instance/",
        "https://127.0.0.1:4003/internal/x",
        "https://10.0.0.5:8443/",
        "https://attacker.example.com/r",
        sub("reserved").endpoint,
      ]) {
        const res = await call(H.list.POST, m, "/api/me/push-subscriptions", { method: "POST", body: { ...sub("ssrf"), endpoint }, appEnv });
        assert.equal(res.status, 400, `${appEnv} ${endpoint}`);
        assert.equal(((await res.json()) as { error: { code: string } }).error.code, "validation_failed");
      }
    }
    assert.equal((await call(H.list.POST, m, "/api/me/push-subscriptions", { method: "POST", body: { ...sub("ip"), endpoint: "https://10.0.0.5/" } })).status, 400);
    const fcm = await call(H.list.POST, m, "/api/me/push-subscriptions", {
      method: "POST",
      body: { ...sub("fcm"), endpoint: `https://fcm.googleapis.com/fcm/send/${run}` },
      appEnv: "production",
    });
    assert.equal(fcm.status, 201, await fcm.clone().text());
    const rows = await owner.$queryRawUnsafe<{ endpoint: string }[]>(`SELECT endpoint FROM push_subscriptions WHERE "userId" = $1`, m.id);
    assert.deepEqual(rows.map((r) => r.endpoint), [`https://fcm.googleapis.com/fcm/send/${run}`]);
  });

  it("ME-10b: a TEST row and its drain row, the kick with runAt; same minute → same id; a disabled device → 409", async () => {
    const m = await member();
    const created = (await (await call(H.list.POST, m, "/api/me/push-subscriptions", { method: "POST", body: sub("test") })).json()).data as { id: string };
    kicks = [];
    const res = await call(H.test.POST, m, `/api/me/push-subscriptions/${created.id}/test`, { method: "POST", params: { id: created.id } });
    assert.equal(res.status, 202, await res.clone().text());
    const { notificationId } = (await res.json()).data as { notificationId: string };
    const [row] = await owner.$queryRawUnsafe<{ kind: string; pushStatus: string; emailStatus: string; data: { subscriptionRef: string }; dedupeKey: string; runAt: Date }[]>(
      `SELECT kind::text AS kind, "pushStatus"::text AS "pushStatus", "emailStatus"::text AS "emailStatus", data, "dedupeKey", "runAt"
         FROM notifications WHERE "referenceId" = $1`,
      notificationId,
    );
    assert.equal(row?.kind, "TEST");
    assert.deepEqual([row?.pushStatus, row?.emailStatus], ["PENDING", "SKIPPED"]);
    assert.equal(row?.data.subscriptionRef, created.id);
    assert.match(row!.dedupeKey, new RegExp(`^test:${created.id}:\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}$`));
    const minute = row!.runAt.toISOString().slice(0, 16);
    const drains = await owner.$queryRawUnsafe<{ status: string }[]>(`SELECT status::text AS status FROM jobs WHERE "dedupeKey" = $1`, `notify-drain:${minute}`);
    assert.equal(drains.length, 1);
    assert.equal(kicks.length, 1);
    assert.deepEqual((kicks[0]!.body as { reason: string; kinds: string[] }).kinds, ["NOTIFY_DISPATCH", "NOTIFY_REMINDERS"]);
    assert.equal((kicks[0]!.body as { reason: string }).reason, "notify");

    const again = await call(H.test.POST, m, `/api/me/push-subscriptions/${created.id}/test`, { method: "POST", params: { id: created.id } });
    assert.equal(((await again.json()).data as { notificationId: string }).notificationId, notificationId);

    await owner.$executeRawUnsafe(`UPDATE push_subscriptions SET "disabledAt" = now() WHERE "referenceId" = $1`, created.id);
    const disabled = await call(H.test.POST, m, `/api/me/push-subscriptions/${created.id}/test`, { method: "POST", params: { id: created.id } });
    assert.equal(disabled.status, 409);
    assert.equal(((await disabled.json()) as { error: { details: { reason: string } } }).error.details.reason, "subscription_disabled");
    await owner.$executeRawUnsafe(`DELETE FROM notifications WHERE "referenceId" = $1`, notificationId);
    await owner.$executeRawUnsafe(`DELETE FROM jobs WHERE "dedupeKey" = $1 AND status = 'QUEUED'`, `notify-drain:${minute}`);
  });

  it("ME-10a: another member's device is 404, the own one is removed", async () => {
    const a = await member();
    const b = await member();
    const created = (await (await call(H.list.POST, a, "/api/me/push-subscriptions", { method: "POST", body: sub("del") })).json()).data as { id: string };
    assert.equal((await call(H.one.DELETE, b, `/api/me/push-subscriptions/${created.id}`, { method: "DELETE", params: { id: created.id } })).status, 404);
    assert.equal((await call(H.one.DELETE, a, `/api/me/push-subscriptions/${created.id}`, { method: "DELETE", params: { id: created.id } })).status, 204);
    assert.equal((await owner.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM push_subscriptions WHERE "referenceId" = $1`, created.id)).length, 0);
  });

  describe("POST and DELETE /api/me/push-devices (docs/native R9)", () => {
    const PATH = "/api/me/push-devices";
    const IDS = { NATIVE_APP_IDS: "tech.playchess.app" };
    // An iPhone writes its UUIDs in upper case; they are stored, and matched on sign-out, in lower case.
    const install = (over: Record<string, unknown> = {}) => ({
      transport: "apns",
      token: randomBytes(32).toString("hex"),
      apnsEnv: "production",
      appId: "tech.playchess.app",
      deviceId: randomUUID().toUpperCase(),
      appVersion: "1.0.0",
      ...over,
    });
    const post = (m: Member, body: unknown, env: Record<string, string> = IDS) => call(H.devices.POST, m, PATH, { method: "POST", body, env });
    const rowsOf = (m: Member) =>
      owner.$queryRawUnsafe<Record<string, unknown>[]>(
        `SELECT "referenceId" AS ref, endpoint, transport, "apnsEnv", "appId", "deviceId", "appVersion", platform, p256dh, auth, failures, "disabledAt"
           FROM push_subscriptions WHERE "userId" = $1 ORDER BY id`,
        m.id,
      );

    it("201 with the row and nextReminderAt; the device list shows the platform and no token; send a test works", async () => {
      const m = await member("Asia/Kolkata");
      const ios = install();
      const res = await post(m, ios);
      assert.equal(res.status, 201, await res.clone().text());
      const data = (await res.json()).data as { id: string; nextReminderAt: string | null };
      assert.ok(data.nextReminderAt);
      const android = install({ transport: "fcm", token: `fcm:${"A".repeat(140)}`, apnsEnv: undefined });
      assert.equal((await post(m, android)).status, 201);
      const rows = await rowsOf(m);
      assert.deepEqual(rows[0], {
        ref: data.id, endpoint: `apns:production:${ios.token}`, transport: "apns", apnsEnv: "production", appId: "tech.playchess.app",
        deviceId: ios.deviceId.toLowerCase(), appVersion: "1.0.0", platform: "ios_app", p256dh: null, auth: null, failures: 0, disabledAt: null,
      });
      assert.deepEqual([rows[1]!.transport, rows[1]!.apnsEnv, rows[1]!.platform], ["fcm", null, "android_app"]);
      const list = await (await call(H.list.GET, m, "/api/me/push-subscriptions")).text();
      assert.ok(!list.includes(String(ios.token)) && !list.includes(String(android.token)), "a token never leaves the server");
      assert.deepEqual((JSON.parse(list) as { data: { items: { platform: string }[] } }).data.items.map((i) => i.platform).sort(), ["android_app", "ios_app"]);
      const sent = await call(H.test.POST, m, `/api/me/push-subscriptions/${data.id}/test`, { method: "POST", params: { id: data.id } });
      assert.equal(sent.status, 202);
      const { notificationId } = (await sent.json()).data as { notificationId: string };
      await owner.$executeRawUnsafe(`DELETE FROM notifications WHERE "referenceId" = $1`, notificationId);
    });

    it("a refreshed token replaces the install's row; the same token again re-enables it", async () => {
      const m = await member();
      const first = install();
      await post(m, first);
      const second = { ...first, token: randomBytes(32).toString("hex"), appVersion: "1.1.0" };
      assert.equal((await post(m, second)).status, 201);
      let rows = await rowsOf(m);
      assert.deepEqual(rows.map((r) => [r.endpoint, r.appVersion]), [[`apns:production:${second.token}`, "1.1.0"]]);
      await owner.$executeRawUnsafe(`UPDATE push_subscriptions SET failures = 5, "disabledAt" = now() WHERE "userId" = $1`, m.id);
      await post(m, second);
      rows = await rowsOf(m);
      assert.deepEqual([rows.length, rows[0]!.failures, rows[0]!.disabledAt], [1, 0, null]);
    });

    it("a phone belongs to the account signed in on it; sign-out removes only the caller's row", async () => {
      const a = await member();
      const b = await member();
      const phone = install();
      await post(a, phone);
      await post(b, { ...phone, token: randomBytes(32).toString("hex") });
      assert.equal((await rowsOf(a)).length, 0, "the earlier account no longer gets this phone's notifications");
      assert.equal((await rowsOf(b)).length, 1);
      const del = (m: Member) => call(H.devices.DELETE, m, `${PATH}?deviceId=${phone.deviceId}`, { method: "DELETE" });
      assert.equal((await del(a)).status, 204);
      assert.equal((await rowsOf(b)).length, 1, "another account's row stays");
      assert.equal((await del(b)).status, 204);
      assert.equal((await rowsOf(b)).length, 0);
      assert.equal((await del(b)).status, 204, "idempotent");
    });

    it("keeps the 20 newest devices", async () => {
      const m = await member();
      for (let i = 0; i < 21; i++) assert.equal((await post(m, install())).status, 201);
      assert.equal((await rowsOf(m)).length, 20);
    });

    it("refuses another app, a malformed token and a body with keys; 503 while no app id is configured; 404 with the flag off", async () => {
      const m = await member();
      const codeOf = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;
      const other = await post(m, install({ appId: "com.example.other" }));
      assert.equal(other.status, 400);
      assert.equal(await codeOf(other), "validation_failed");
      for (const bad of [{ token: "nothex" }, { apnsEnv: "prod" }, { keys: {} }, { deviceId: "" }, { transport: "web" }]) {
        assert.equal((await post(m, install(bad))).status, 400, JSON.stringify(bad));
      }
      const off = await post(m, install(), {});
      assert.equal(off.status, 503);
      assert.equal(await codeOf(off), "not_configured");
      process.env.FLAGS_OVERRIDE = "account-v3:off";
      try {
        assert.equal((await post(m, install())).status, 404);
      } finally {
        process.env.FLAGS_OVERRIDE = "account-v3:on";
      }
      assert.equal((await rowsOf(m)).length, 0);
    });

    it("the database refuses a row of a mixed shape", async () => {
      const m = await member();
      await assert.rejects(
        owner.$executeRawUnsafe(
          `INSERT INTO push_subscriptions ("referenceId", "userId", endpoint, transport, platform) VALUES ($1, $2, 'apns:x', 'apns', 'ios_app')`,
          `cbad${run}`.padEnd(25, "0").slice(0, 25),
          m.id,
        ),
        /push_subscriptions_transport_check/,
      );
    });
  });

  it("ME-18: a valid signed click sets clickedAt once; a bad signature changes nothing; always 204", async () => {
    const m = await member();
    const { signPushClick } = await import("@repo/domain/notify/tokens");
    const { createTestNotification } = await import("@/lib/notify/producers.server");
    const { prisma } = await import("@/lib/prisma");
    const sid = `cs${run}`.padEnd(25, "0").slice(0, 25);
    const out = await createTestNotification(prisma, { userId: m.id, subscriptionRef: sid, now: new Date() }, { kick: false });
    assert.ok(out.created && out.ref);
    const clicked = async (body: string) => call(H.clicked.POST, null, "/api/push/clicked", { method: "POST", raw: body, contentType: "text/plain" });
    const bad = await clicked(JSON.stringify({ id: out.ref, sig: "A".repeat(43) }));
    assert.equal(bad.status, 204);
    const read = async () => (await owner.$queryRawUnsafe<{ clickedAt: Date | null }[]>(`SELECT "clickedAt" FROM notifications WHERE "referenceId" = $1`, out.ref))[0]!.clickedAt;
    assert.equal(await read(), null);
    assert.equal((await clicked(JSON.stringify({ id: out.ref, sig: signPushClick(out.ref!, CLICK) }))).status, 204);
    const first = await read();
    assert.ok(first);
    await new Promise((r) => setTimeout(r, 20));
    await clicked(JSON.stringify({ id: out.ref, sig: signPushClick(out.ref!, CLICK) }));
    assert.equal((await read())?.getTime(), first.getTime(), "set once");
    assert.equal((await clicked("not json")).status, 204);
  });
});
