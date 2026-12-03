/**
 * ME-17a/b one-click unsubscribe on a real Postgres (phase-10 plan §12.2 `unsubscribe.test`, §7.1, §7.3; RFC 8058):
 *
 *   GET page   renders the question for a valid token and "This link has expired." otherwise, and writes nothing
 *              (mail scanners prefetch links): `user_settings` is byte-identical before and after
 *   POST       a valid token turns off only that channel's email through `patchPreferences` (version bump, the derived
 *              `emailOptIns` recomputed by the one derivation) and tells the member's devices (`prefs:updated`, the emit's
 *              transport seam); `kind = all` turns off every email channel; tampered or expired → 410 `gone` and
 *              nothing written; a token for a member who no longer exists answers done
 *
 * The route runs through route() (no session: the token is the authority) as `replay_app`. Members are real `users`
 * rows. Skipped unless TEST_DATABASE_URL is set. Loopback hosts only.
 */
import nodeModule from "node:module";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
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
const SECRET = `unsub-${"z".repeat(40)}`;

function assertLocal(url: string): void {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(host)) throw new Error(`refusing to run against ${host}: use a local Postgres`);
}

type Route = import("@/lib/api/route").RouteHandler;
type Member = { id: bigint; ref: string };
const run = `${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
let n = 0;

describe("ME-17 unsubscribe (Postgres)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let owner!: import("@repo/db").PrismaClient;
  let harness!: typeof import("../helpers/route-harness");
  let POST!: Route;
  let sign!: typeof import("@repo/domain/notify/tokens").signUnsubscribeToken;
  const emits: unknown[] = [];
  let restoreEmit: (() => void) | null = null;
  const members: Member[] = [];
  const saved = { ...process.env };

  before(async () => {
    assertLocal(TEST_URL!);
    assertLocal(APP_URL!);
    process.env.DATABASE_URL = APP_URL;
    process.env.UNSUBSCRIBE_SECRET = SECRET;
    process.env.INTERNAL_API_SECRET = `web:${randomBytes(32).toString("base64")}`;
    process.env.WS_INTERNAL_URL = "http://127.0.0.1:5998";
    const db = await import("@repo/db");
    owner = new db.PrismaClient({ datasourceUrl: TEST_URL });
    harness = await import("../helpers/route-harness");
    POST = ((await import("@/app/api/email/unsubscribe/route")) as unknown as { POST: Route }).POST;
    sign = (await import("@repo/domain/notify/tokens")).signUnsubscribeToken;
    const { setPrefsEmitTransport } = await import("@/lib/prefs/emit.server");
    restoreEmit = setPrefsEmitTransport((async (_url: string, init: RequestInit) => {
      emits.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ delivered: 1 }), { status: 202 });
    }) as unknown as typeof fetch);
  });

  after(async () => {
    restoreEmit?.();
    if (members.length) await owner.$executeRawUnsafe(`DELETE FROM users WHERE id = ANY($1::bigint[])`, members.map((m) => m.id));
    await owner?.$disconnect();
    const { prisma } = await import("@/lib/prisma");
    await prisma.$disconnect();
    for (const k of ["DATABASE_URL", "UNSUBSCRIBE_SECRET", "INTERNAL_API_SECRET", "WS_INTERNAL_URL"]) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  async function member(): Promise<Member> {
    n += 1;
    const ref = `c${run}u${String(n).padStart(3, "0")}`.slice(0, 25).padEnd(25, "0");
    const rows = await owner.$queryRawUnsafe<{ id: bigint }[]>(
      `INSERT INTO users ("referenceId", code, "googleId", email, name, "timeZone", "updatedAt")
       VALUES ($1, $2, $3, $4, 'Unsub Member', 'Asia/Kolkata', (now() AT TIME ZONE 'UTC')) RETURNING id`,
      ref,
      `p10u${run}${n}`.slice(0, 20),
      `google-p10u-${run}-${n}`,
      `p10u-${run}-${n}@test.invalid`,
    );
    // The member's stored preferences: a board choice and the default notification channels.
    await owner.$executeRawUnsafe(
      `INSERT INTO user_settings ("userId", prefs, "prefsVersion", "emailOptIns", "updatedAt") VALUES ($1, '{"v":1,"board":{"theme":"walnut"}}', 4, '{TOURNAMENT_STARTING,WEEKLY_PROGRESS}', now())`,
      rows[0]!.id,
    );
    const m = { id: rows[0]!.id, ref };
    members.push(m);
    return m;
  }

  const settings = async (m: Member) =>
    (await owner.$queryRawUnsafe<{ prefs: { notifications?: { channels?: Record<string, { email?: boolean }> }; board?: unknown }; version: number; emailOptIns: string[] }[]>(
      `SELECT prefs, "prefsVersion" AS version, "emailOptIns" FROM user_settings WHERE "userId" = $1`,
      m.id,
    ))[0]!;

  async function post(token: string, body = "List-Unsubscribe=One-Click") {
    const t = harness.installTestDeps({ userId: null, viewer: null, env: { ROUTE_VALIDATE_RESPONSES: "1" }, clock: Date.now() });
    try {
      const res = await POST(
        harness.request(`/api/email/unsubscribe?t=${encodeURIComponent(token)}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body }),
        harness.noParams(),
      );
      for (const task of t.recorded.afterTasks.splice(0)) await task();
      return res;
    } finally {
      t.restore();
    }
  }

  it("the page verifies the token and writes nothing", async () => {
    const m = await member();
    const before = await settings(m);
    const token = sign({ userRef: m.ref, kind: "weekly_progress", now: new Date() }, SECRET);
    const { checkUnsubscribeToken, UNSUBSCRIBE_LABEL } = await import("@/lib/notify/unsubscribe.server");
    const ok = checkUnsubscribeToken(token, new Date());
    assert.ok(ok.ok && ok.kind === "weekly_progress" && UNSUBSCRIBE_LABEL[ok.kind] === "weekly progress");
    const React = await import("react");
    // tsx compiles the page's JSX with the classic runtime (as the other component tests set it up).
    (globalThis as unknown as { React: typeof React }).React = React;
    const { renderToStaticMarkup } = await import("react-dom/server");
    const Page = (await import("@/app/email/unsubscribe/page")).default;
    const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ t: token }) }));
    assert.match(html, /Stop weekly progress emails\?/);
    assert.match(html, />Unsubscribe</);
    const expired = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ t: `${token.slice(0, -3)}AAA` }) }));
    assert.match(expired, /This link has expired\./);
    assert.deepEqual(await settings(m), before, "a GET never writes");
  });

  it("POST turns off only that channel's email through patchPreferences, bumps the version and tells the devices", async () => {
    const m = await member();
    emits.length = 0;
    const res = await post(sign({ userRef: m.ref, kind: "weekly_progress", now: new Date() }, SECRET));
    assert.equal(res.status, 200, await res.clone().text());
    assert.deepEqual((await res.json()).data, { kind: "weekly_progress", done: true });
    const s = await settings(m);
    assert.equal(s.version, 5);
    assert.equal(s.prefs.notifications?.channels?.weekly_progress?.email, false);
    assert.deepEqual(Object.keys(s.prefs.notifications?.channels ?? {}), ["weekly_progress"], "no other channel written");
    assert.deepEqual(s.prefs.board, { theme: "walnut" }, "other sections untouched");
    assert.deepEqual(s.emailOptIns, ["TOURNAMENT_STARTING"], "the derived opt-ins follow (tournament start stays on by default)");
    assert.equal(emits.length, 1);
    assert.deepEqual((emits[0] as { event: string; data: unknown }).event, "prefs:updated");
    assert.deepEqual((emits[0] as { data: unknown }).data, { v: 1, version: 5 });
  });

  it("kind = all turns off every email channel", async () => {
    const m = await member();
    const res = await post(sign({ userRef: m.ref, kind: "all", now: new Date() }, SECRET), "");
    assert.equal(res.status, 200);
    const s = await settings(m);
    const channels = s.prefs.notifications?.channels ?? {};
    assert.equal(Object.keys(channels).length, 7);
    assert.ok(Object.values(channels).every((c) => c.email === false));
    assert.deepEqual(s.emailOptIns, []);
  });

  it("tampered, expired or foreign-key tokens → 410 and nothing written; a token for a gone member answers done", async () => {
    const m = await member();
    const before = await settings(m);
    const good = sign({ userRef: m.ref, kind: "challenge", now: new Date() }, SECRET);
    const [payload, sig] = good.split(".") as [string, string];
    const tampered = `${Buffer.from(`${m.ref}.all.${Math.floor(Date.now() / 1000) + 99999}`).toString("base64url")}.${sig}`;
    const expired = sign({ userRef: m.ref, kind: "challenge", now: new Date(Date.now() - 2 * 365 * 86_400_000) }, SECRET);
    const foreign = sign({ userRef: m.ref, kind: "challenge", now: new Date() }, `other-${"q".repeat(40)}`);
    for (const t of [tampered, expired, foreign, `${payload}.${sig.slice(0, -2)}xx`]) {
      const res = await post(t);
      assert.equal(res.status, 410, t);
      assert.equal(((await res.json()) as { error: { code: string } }).error.code, "gone");
    }
    assert.deepEqual(await settings(m), before);
    const gone = await post(sign({ userRef: `cgone${run}`.padEnd(25, "0").slice(0, 25), kind: "challenge", now: new Date() }, SECRET));
    assert.equal(gone.status, 200);
  });
});
