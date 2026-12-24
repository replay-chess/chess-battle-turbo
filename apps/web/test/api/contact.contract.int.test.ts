/**
 * A3 `POST /api/contact` contract (phase-11 plan §7.3 A3, §12.2 row "POST /api/contact", §8.11, D9, D20): the real
 * handler through route() on a real Postgres after `prisma migrate deploy` (M11), with P2's idempotency_keys and the
 * product's own writer and delivery code. Only the outside parties are stood in for: BotID (the 403 case) and Resend
 * (the dry-run hook, and a recording sender for the cron retry). Responses parse with the CT schema.
 *   - 202 + reference; the row is RECEIVED with its context and a 32-hex IP hash; after() sends in dry-run → SENT;
 *   - 400 with the field map; 400 without an Idempotency-Key; 413 over 16 KB; BotID bot → 403;
 *   - honeypot → 202 with a reference, a SPAM row, nothing scheduled;
 *   - the same key again → the same reference, `Idempotent-Replayed`, one row; another body with that key → 422;
 *   - 4th message from one email within an hour → 429 even after TRUNCATE rate_limit_buckets (durable, D20);
 *     6th from one IP → 429; retryAfterSec counts to the oldest row's hour;
 *   - signed in: the row carries the user id;
 *   - the native apps (docs/native 01 B1): a signed-in Bearer request without a session cookie skips BotID; the 6th
 *     message of one member in an hour → 429 whatever address or network it comes from;
 *   - the daily cron: support-retry sends a FAILED row (SENT, Resend id, attempts + 1) and skips old ones;
 *     support-prune deletes rows older than 180 days only; both idempotent.
 * Local Postgres only.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, describe, it } from "node:test";
import { PrismaClient } from "@repo/db";
import { ContactResponse } from "@repo/contracts/http/contact";
import { contactEndpoints } from "@repo/contracts/http/registry/contact";
import type { RouteHandler } from "@/lib/api/route";
import type { CronContext } from "@/lib/cron/tasks";
import { installTestDeps, noParams, request, viewerFixture } from "../helpers/route-harness";

// Phase 11 routes answer only with their switch on (lib/p11/api-gate.ts, FIX-1): on here; the off case is tested below.
process.env.NEXT_PUBLIC_PUBLIC_V3 = "on";

const url = process.env.TEST_DATABASE_URL;

function localOnly(u: string): void {
  const host = new URL(u).hostname;
  if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(host)) throw new Error(`refusing to run against ${host}: local Postgres only`);
}

const ORIGIN = "http://localhost:3000";
const HOOKS = { NEXT_PUBLIC_APP_ENV: "test", ALLOW_TEST_HOOKS: "1", CONTACT_EMAIL_DRY_RUN: "1", SUPPORT_INBOX: "support@example.test" };

describe("POST /api/contact (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: PrismaClient;
  let POST: RouteHandler;
  let restoreDeps: (() => void) | null = null;
  const run = Date.now().toString(36);
  const email = (n: string) => `contact-ct-${run}-${n}@example.test`;
  const ip = (n: number) => `198.51.${(Number.parseInt(run.slice(-3), 36) % 200) + 1}.${n}`;
  const clerkId = `user_contactct_${run}`;
  let userId: bigint;
  const keys: string[] = [];

  const body = (over: Record<string, unknown> = {}) => ({
    name: "Ana Example",
    email: email("a"),
    topic: "billing",
    message: "My membership still says activating after checkout.",
    context: { path: "/checkout/activating", ref: "sub_123" },
    ...over,
  });

  const post = (b: unknown, opts: { ip?: string; key?: string | null; raw?: string; headers?: Record<string, string> } = {}) => {
    const key = opts.key === undefined ? randomUUID() : opts.key;
    if (key) keys.push(key);
    return POST(
      request("/api/contact", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15",
          "x-forwarded-for": opts.ip ?? ip(1),
          ...(key ? { "idempotency-key": key } : {}),
          ...opts.headers,
        },
        body: opts.raw ?? JSON.stringify(b),
      }),
      noParams(),
    );
  };

  const rowsOf = (address: string) => db.supportRequest.findMany({ where: { email: address }, orderBy: { id: "asc" } });

  before(async () => {
    localOnly(url!);
    Object.assign(process.env, { DATABASE_URL: url, DIRECT_URL: url });
    db = new PrismaClient({ datasourceUrl: url });
    const u = await db.user.create({
      data: { googleId: clerkId, email: `contact-ct-user-${run}@example.test`, name: "Contact Contract", code: `${run.slice(-5).toUpperCase()}K`.padStart(6, "K") },
      select: { id: true },
    });
    userId = u.id;
    ({ POST } = (await import("@/app/api/contact/route")) as unknown as { POST: RouteHandler });
    const { setContactRouteDeps } = await import("@/lib/support/contact-deps.server");
    const { deliverSupportRequest } = await import("@/lib/support/contact.server");
    const { rawDb } = await import("@/lib/games/snapshot.server");
    // Delivery runs for real against this database, with the dry-run hook instead of Resend.
    restoreDeps = setContactRouteDeps({
      deliver: (id) => deliverSupportRequest(id, { db: rawDb(db), env: HOOKS, now: () => new Date() }),
    });
  });

  afterEach(() => undefined);

  after(async () => {
    restoreDeps?.();
    await db.supportRequest.deleteMany({ where: { OR: [{ email: { startsWith: `contact-ct-${run}-` } }, { userId }] } });
    await db.$executeRawUnsafe(`DELETE FROM idempotency_keys WHERE key = ANY($1::varchar[])`, keys);
    await db.user.deleteMany({ where: { id: userId } });
    await db.$disconnect();
  });

  it("NEXT_PUBLIC_PUBLIC_V3 off: 404 not_found before route() runs, no row, no idempotency key, no email", async () => {
    const t = installTestDeps({ env: HOOKS });
    process.env.NEXT_PUBLIC_PUBLIC_V3 = "off";
    try {
      const key = randomUUID();
      const res = await post(body({ email: email("off") }), { ip: ip(9), key });
      assert.equal(res.status, 404);
      assert.equal(res.headers.get("cache-control"), "private, no-store");
      assert.equal(((await res.json()) as { error: { code: string } }).error.code, "not_found");
      assert.equal((await rowsOf(email("off"))).length, 0);
      const stored = await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*)::bigint AS n FROM idempotency_keys WHERE key = $1`, key);
      assert.equal(Number(stored[0]!.n), 0);
      assert.equal(t.recorded.afterTasks.length, 0);
    } finally {
      process.env.NEXT_PUBLIC_PUBLIC_V3 = "on";
      t.restore();
    }
  });

  it("the handler uses the registry spec (contact-burst 2/60 s by IP, 16 KB, 202)", () => {
    const spec = (POST as unknown as { spec: { rateLimit: unknown; maxBodyBytes: number; status: number } }).spec;
    assert.deepEqual(spec.rateLimit, contactEndpoints.create.rateLimit);
    assert.equal(spec.maxBodyBytes, 16_384);
    assert.equal(spec.status, 202);
  });

  it("202 with a reference; a RECEIVED row with context and IP hash; after() sends it (dry run) → SENT", async () => {
    const t = installTestDeps({ env: HOOKS });
    try {
      const res = await post(body({ email: email("ok") }), { ip: ip(10) });
      assert.equal(res.status, 202);
      assert.equal(res.headers.get("cache-control"), "private, no-store");
      const data = ContactResponse.parse(((await res.json()) as { data: unknown }).data);
      const rows = await rowsOf(email("ok"));
      assert.equal(rows.length, 1);
      const row = rows[0]!;
      assert.equal(data.reference, `RC-${20000n + row.id}`);
      assert.equal(row.status, "RECEIVED");
      assert.equal(row.topic, "BILLING");
      assert.equal(row.userId, null);
      assert.match(row.ipHash ?? "", /^[0-9a-f]{32}$/);
      assert.deepEqual(row.context, { v: 1, path: "/checkout/activating", ref: "sub_123", appEnv: "test", deviceClass: "desktop" });
      assert.equal(t.recorded.afterTasks.length, 1);
      await t.recorded.afterTasks[0]!();
      const sent = await db.supportRequest.findUniqueOrThrow({ where: { id: row.id } });
      assert.equal(sent.status, "SENT");
      assert.equal(sent.attempts, 1);
      assert.ok(sent.sentAt);
    } finally {
      t.restore();
    }
  });

  it("400 with the field map; 400 without an Idempotency-Key; 413 over 16 KB", async () => {
    const t = installTestDeps({ env: HOOKS });
    try {
      const bad = await post(body({ email: "not-an-email", message: "short" }), { ip: ip(11) });
      assert.equal(bad.status, 400);
      const err = ((await bad.json()) as { error: { code: string; fields: Record<string, string> } }).error;
      assert.equal(err.code, "validation_failed");
      assert.ok(err.fields.email && err.fields.message, JSON.stringify(err.fields));
      const noKey = await post(body({ email: email("nokey") }), { ip: ip(11), key: null });
      assert.equal(noKey.status, 400);
      assert.equal(((await noKey.json()) as { error: { fields: Record<string, string> } }).error.fields["Idempotency-Key"], "Required");
      const huge = await post(null, { ip: ip(11), raw: JSON.stringify(body({ email: email("huge"), message: "x".repeat(17_000) })) });
      assert.equal(huge.status, 413);
      assert.equal((await rowsOf(email("nokey"))).length + (await rowsOf(email("huge"))).length, 0);
    } finally {
      t.restore();
    }
  });

  it("BotID says bot → 403, nothing stored", async () => {
    const { setContactRouteDeps } = await import("@/lib/support/contact-deps.server");
    const restore = setContactRouteDeps({ botCheck: async () => ({ isBot: true }) });
    const t = installTestDeps({ env: HOOKS });
    try {
      const res = await post(body({ email: email("bot") }), { ip: ip(12) });
      assert.equal(res.status, 403);
      assert.equal(((await res.json()) as { error: { code: string } }).error.code, "forbidden");
      assert.equal((await rowsOf(email("bot"))).length, 0);
    } finally {
      t.restore();
      restore();
    }
  });

  it("docs/native B1: a signed-in Bearer request without a session cookie skips BotID; nothing else does", async () => {
    const { setContactRouteDeps } = await import("@/lib/support/contact-deps.server");
    let checks = 0;
    const restore = setContactRouteDeps({
      botCheck: async () => {
        checks += 1;
        return { isBot: true };
      },
    });
    const viewer = viewerFixture({ id: userId });
    const app = { authorization: "Bearer header.payload.signature", "x-rc-client": "ios/1.0.0 (1)" };
    const signedIn = () => installTestDeps({ env: HOOKS, userId: clerkId, viewer });
    try {
      let t = signedIn();
      const ok = await post(body({ email: email("app") }), { ip: ip(80), headers: app });
      t.restore();
      assert.equal(ok.status, 202, await ok.clone().text());
      assert.equal(checks, 0);
      assert.equal((await rowsOf(email("app")))[0]!.userId, userId);

      // A browser session (it always has the cookie), the client header alone, and a token nobody is signed in with.
      t = signedIn();
      const browser = await post(body({ email: email("app") }), { ip: ip(81), headers: { ...app, cookie: "__session=x.y.z" } });
      const claimed = await post(body({ email: email("app") }), { ip: ip(82), headers: { "x-rc-client": app["x-rc-client"] } });
      t.restore();
      t = installTestDeps({ env: HOOKS });
      const nobody = await post(body({ email: email("app") }), { ip: ip(83), headers: app });
      t.restore();
      assert.deepEqual([browser.status, claimed.status, nobody.status], [403, 403, 403]);
      assert.equal(checks, 3);
      assert.equal((await rowsOf(email("app"))).length, 1);

      // 5 an hour per member: other addresses and networks do not help (one is stored above).
      t = signedIn();
      for (let i = 0; i < 4; i++) assert.equal((await post(body({ email: email(`app${i}`) }), { ip: ip(84 + i), headers: app })).status, 202, `message ${i + 2}`);
      const sixth = await post(body({ email: email("app9") }), { ip: ip(90), headers: app });
      t.restore();
      assert.equal(sixth.status, 429);
      assert.equal((await rowsOf(email("app9"))).length, 0);
    } finally {
      restore();
      await db.supportRequest.deleteMany({ where: { userId } });
    }
  });

  it("honeypot: 202 with a real-looking reference, a SPAM row, nothing scheduled", async () => {
    const t = installTestDeps({ env: HOOKS });
    try {
      const res = await post(body({ email: email("spam"), website: "https://spam.example" }), { ip: ip(13) });
      assert.equal(res.status, 202);
      const data = ContactResponse.parse(((await res.json()) as { data: unknown }).data);
      const rows = await rowsOf(email("spam"));
      assert.equal(rows.length, 1);
      assert.equal(rows[0]!.status, "SPAM");
      assert.equal(data.reference, `RC-${20000n + rows[0]!.id}`);
      assert.equal(t.recorded.afterTasks.length, 0);
    } finally {
      t.restore();
    }
  });

  it("idempotent: the same key replays the same reference (one row); another body with that key → 422", async () => {
    const t = installTestDeps({ env: HOOKS });
    try {
      const key = randomUUID();
      const b = body({ email: email("idem") });
      const first = await post(b, { ip: ip(14), key });
      const second = await post(b, { ip: ip(14), key });
      assert.equal(first.status, 202);
      assert.equal(second.status, 202);
      assert.equal(second.headers.get("idempotent-replayed"), "true");
      const r1 = ContactResponse.parse(((await first.json()) as { data: unknown }).data).reference;
      const r2 = ContactResponse.parse(((await second.json()) as { data: unknown }).data).reference;
      assert.equal(r1, r2);
      assert.equal((await rowsOf(email("idem"))).length, 1);
      assert.equal(t.recorded.afterTasks.length, 1, "a replay schedules no second email");
      const other = await post({ ...b, message: "A different message with the same key." }, { ip: ip(14), key });
      assert.equal(other.status, 422);
      assert.equal(((await other.json()) as { error: { code: string } }).error.code, "idempotency_key_reused");
    } finally {
      t.restore();
    }
  });

  it("durable limits (D20): the 4th message from one email in an hour → 429 even after TRUNCATE rate_limit_buckets", async () => {
    const t = installTestDeps({ env: HOOKS });
    try {
      for (let i = 0; i < 3; i++) assert.equal((await post(body({ email: email("lim") }), { ip: ip(20 + i) })).status, 202);
      await db.$executeRawUnsafe("TRUNCATE rate_limit_buckets");
      const res = await post(body({ email: email("lim") }), { ip: ip(30) });
      assert.equal(res.status, 429);
      const err = ((await res.json()) as { error: { code: string; retryAfterSec: number } }).error;
      assert.equal(err.code, "rate_limited");
      assert.ok(err.retryAfterSec > 3500 && err.retryAfterSec <= 3600, String(err.retryAfterSec));
      assert.ok(Number(res.headers.get("retry-after")) > 0);
      assert.equal((await rowsOf(email("lim"))).length, 3);
    } finally {
      t.restore();
    }
  });

  it("durable limits: the 6th message from one IP in an hour → 429 (SPAM rows count)", async () => {
    const t = installTestDeps({ env: HOOKS });
    try {
      const sameIp = ip(40);
      for (let i = 0; i < 5; i++) {
        const b = body({ email: email(`ip${i}`), ...(i === 0 ? { website: "x" } : {}) });
        assert.equal((await post(b, { ip: sameIp })).status, 202, `message ${i + 1}`);
      }
      const res = await post(body({ email: email("ip5") }), { ip: sameIp });
      assert.equal(res.status, 429);
      assert.equal((await rowsOf(email("ip5"))).length, 0);
    } finally {
      t.restore();
    }
  });

  it("the per-email limit ignores a +tag: the 4th message to one inbox in an hour → 429 (FIX-1, security F4)", async () => {
    const t = installTestDeps({ env: HOOKS });
    try {
      const tagged = (tag: string) => email("plus").replace("@", `+${tag}@`);
      assert.equal((await post(body({ email: email("plus") }), { ip: ip(60) })).status, 202);
      assert.equal((await post(body({ email: tagged("a") }), { ip: ip(61) })).status, 202);
      assert.equal((await post(body({ email: tagged("b").toUpperCase() }), { ip: ip(62) })).status, 202);
      const res = await post(body({ email: tagged("c") }), { ip: ip(63) });
      assert.equal(res.status, 429);
      assert.equal((await rowsOf(tagged("c"))).length, 0);
      assert.equal((await rowsOf(tagged("a"))).length, 1, "the row keeps the address as typed");
    } finally {
      t.restore();
    }
  });

  it("an address whose local part starts with + is counted by the same key in SQL and JS: the 4th → 429 (verify-2 correctness 4)", async () => {
    const t = installTestDeps({ env: HOOKS });
    try {
      const domain = `lead-${run}.example.test`; // its own domain: every leading-+ address of a domain shares one key
      const lead = (tag: string) => `+${tag}@${domain}`;
      assert.equal((await post(body({ email: lead("p1") }), { ip: ip(70) })).status, 202);
      assert.equal((await post(body({ email: lead("p2") }), { ip: ip(71) })).status, 202);
      assert.equal((await post(body({ email: lead("p3") }), { ip: ip(72) })).status, 202);
      const res = await post(body({ email: lead("p4") }), { ip: ip(73) });
      assert.equal(res.status, 429);
      assert.equal((await rowsOf(lead("p4"))).length, 0);
    } finally {
      t.restore();
    }
  });

  it("the 429's retryAfterSec follows the tripped limit, not an older row of the other one (FIX-1, correctness 3)", async () => {
    const { insertSupportRequestSql, contactIpHash } = await import("@/lib/support/contact.server");
    // The route's clock is the harness's (FIXED_NOW unless `clock` is given): the rows are placed relative to it.
    const now = Date.now();
    const t = installTestDeps({ env: HOOKS, clock: now });
    try {
      const at = (min: number) => new Date(now - min * 60_000);
      const shared = ip(70);
      const row = (address: string, ipHash: string | null, minutesAgo: number) =>
        db.$queryRaw(
          insertSupportRequestSql({
            userId: null,
            name: "Ana Example",
            email: address,
            topic: "other",
            message: "An earlier message in this hour.",
            context: { v: 1, appEnv: "test" },
            spam: false,
            ipHash,
            now: at(minutesAgo),
          }),
        );
      // This IP's own message (another address), moved back to 50 min ago, and three rows for the address from other IPs.
      assert.equal((await post(body({ email: email("ra-other") }), { ip: shared })).status, 202);
      const own = (await rowsOf(email("ra-other")))[0]!;
      await db.supportRequest.update({ where: { id: own.id }, data: { createdAt: at(50) } });
      for (const m of [30, 20, 10]) await row(email("ra"), contactIpHash(ip(71 + m), "other"), m);
      const res = await post(body({ email: email("ra") }), { ip: shared });
      assert.equal(res.status, 429);
      const err = ((await res.json()) as { error: { retryAfterSec: number } }).error;
      // The email's oldest row (30 min) frees the slot: ~1800 s. The union's oldest (50 min) would say ~600 s.
      assert.ok(err.retryAfterSec > 1700 && err.retryAfterSec <= 1800, String(err.retryAfterSec));
    } finally {
      t.restore();
    }
  });

  it("a NUL character in the message is dropped, not a 500 (FIX-1, correctness 2)", async () => {
    const t = installTestDeps({ env: HOOKS });
    try {
      const res = await post(body({ email: email("nul"), name: "Ana\u0000 Example", message: "Pasted from a terminal:\u0000 exit code 1." }), { ip: ip(80) });
      assert.equal(res.status, 202);
      const rows = await rowsOf(email("nul"));
      assert.equal(rows.length, 1);
      assert.equal(rows[0]!.name, "Ana Example");
      assert.equal(rows[0]!.message, "Pasted from a terminal: exit code 1.");
    } finally {
      t.restore();
    }
  });

  it("signed in: the row carries the user id", async () => {
    const t = installTestDeps({ env: HOOKS, userId: clerkId, viewer: viewerFixture({ id: userId, clerkUserId: clerkId }) });
    try {
      const res = await post(body({ email: email("member"), topic: "coach" }), { ip: ip(50) });
      assert.equal(res.status, 202);
      const rows = await rowsOf(email("member"));
      assert.equal(rows[0]!.userId, userId);
      assert.equal(rows[0]!.topic, "COACH");
    } finally {
      t.restore();
    }
  });

  it("two overlapping deliveries of one FAILED row: one claims and sends, the other skips (verify-2 correctness 3)", async () => {
    const { deliverSupportRequest } = await import("@/lib/support/contact.server");
    const { rawDb } = await import("@/lib/games/snapshot.server");
    const row = await db.supportRequest.create({
      data: { name: "Dup Case", email: email("dup"), topic: "BUG", message: "Sent twice by two cron runs?", status: "FAILED", attempts: 1, lastError: "http_500" },
      select: { id: true },
    });
    const sent: string[] = [];
    const deps = {
      db: rawDb(db),
      env: { SUPPORT_INBOX: "support@example.test", NEXT_PUBLIC_APP_ENV: "test" },
      now: () => new Date(),
      send: async (m: { to: string }) => {
        sent.push(m.to);
        await new Promise((r) => setTimeout(r, 150)); // Resend's round trip: the other run starts meanwhile
        return { ok: true as const, id: `re_dup_${sent.length}` };
      },
    };
    const results = await Promise.all([deliverSupportRequest(row.id, deps), deliverSupportRequest(row.id, deps)]);
    assert.deepEqual([...results].sort(), ["sent", "skipped"]);
    assert.equal(sent.filter((to) => to === "support@example.test").length, 1, sent.join(","));
    assert.ok(sent.filter((to) => to === email("dup")).length <= 1, sent.join(","));
    const after = await db.supportRequest.findUniqueOrThrow({ where: { id: row.id } });
    assert.equal(after.status, "SENT");
    assert.equal(after.attempts, 2, "attempts counted once");
    assert.equal(after.lastError, null);
  });

  it("daily cron: support-retry sends FAILED rows inside 24 h (not older ones); support-prune keeps 180 days", async () => {
    const { createSupportRetry, createSupportPrune } = await import("@/lib/cron/tasks/support");
    const { rawDb } = await import("@/lib/games/snapshot.server");
    const now = new Date();
    const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);
    const mk = (n: string, data: Record<string, unknown>) =>
      db.supportRequest.create({
        data: { name: "Cron Case", email: email(n), topic: "BUG", message: "The board froze after a premove.", ...data },
        select: { id: true },
      });
    const failed = await mk("cron-failed", { status: "FAILED", attempts: 1, lastError: "http_500", createdAt: hoursAgo(2) });
    const stale = await mk("cron-stale", { status: "FAILED", attempts: 1, lastError: "http_500", createdAt: hoursAgo(30) });
    const spent = await mk("cron-spent", { status: "FAILED", attempts: 3, lastError: "http_500", createdAt: hoursAgo(3) });
    const old = await mk("cron-old", { status: "SENT", attempts: 1, createdAt: new Date(now.getTime() - 181 * 86_400_000) });
    const young = await mk("cron-young", { status: "SENT", attempts: 1, createdAt: new Date(now.getTime() - 179 * 86_400_000) });

    const sent: string[] = [];
    const ctx: CronContext = { now, clock: () => now.getTime(), sleep: async () => undefined, after: () => undefined, deadlineMs: now.getTime() + 45_000 };
    const retry = createSupportRetry({
      db: async () => rawDb(db),
      env: () => ({ SUPPORT_INBOX: "support@example.test", NEXT_PUBLIC_APP_ENV: "test" }),
      send: async (m) => {
        sent.push(m.to);
        return { ok: true, id: `re_${sent.length}` };
      },
    });
    const r1 = await retry.run(ctx);
    assert.ok(r1.count >= 1, JSON.stringify(r1));
    const f = await db.supportRequest.findUniqueOrThrow({ where: { id: failed.id } });
    assert.equal(f.status, "SENT");
    assert.equal(f.attempts, 2);
    assert.match(f.emailId ?? "", /^re_\d+$/);
    assert.equal(f.lastError, null);
    assert.equal((await db.supportRequest.findUniqueOrThrow({ where: { id: stale.id } })).status, "FAILED");
    assert.equal((await db.supportRequest.findUniqueOrThrow({ where: { id: spent.id } })).status, "FAILED");
    assert.ok(sent.includes("support@example.test") && sent.includes(email("cron-failed")), sent.join(","));
    const r2 = await retry.run(ctx);
    assert.equal((await db.supportRequest.findUniqueOrThrow({ where: { id: failed.id } })).attempts, 2, `idempotent: ${JSON.stringify(r2)}`);

    const prune = createSupportPrune({ db: async () => rawDb(db) });
    const p1 = await prune.run(ctx);
    assert.ok(p1.count >= 1);
    assert.equal(await db.supportRequest.count({ where: { id: old.id } }), 0);
    assert.equal(await db.supportRequest.count({ where: { id: young.id } }), 1);
    assert.equal((await prune.run(ctx)).count, 0);
  });
});
