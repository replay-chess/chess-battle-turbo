/**
 * The prefs sync engine against the real ME-3 route on a real Postgres (phase-09 plan §13.2 WP-H acceptance; §5.4):
 * a member's laptop with two tabs (Node's real BroadcastChannel between them) and a phone, every store seeded by the real
 * DAL (`getPlayPrefs`), every PATCH and GET through route() and `@repo/domain/prefs` on `user_settings`. The route's
 * `prefs:updated` emit (after the response) is captured at internalFetch's transport and fanned out to every open tab,
 * the way the socket's user room does (the delivery itself is test/api/preferences.int.test.ts's real-socket case).
 *
 *   - a change in one tab shows in the sibling at once and is ONE PATCH from the tab that made it;
 *   - neither laptop tab refetches on `prefs:updated` (the sibling got the version over BroadcastChannel);
 *   - the phone refetches once and shows the change; after a reload (a new store from the DAL) it is still there.
 *
 * Skipped unless TEST_DATABASE_URL is set. Throwaway databases only.
 */
import nodeModule from "node:module";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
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

function assertLocal(url: string): void {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(host)) throw new Error(`refusing to run against ${host}: use a local Postgres`);
}

describe("prefs sync ↔ ME-3 on Postgres (two tabs + another device)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let owner!: import("@repo/db").PrismaClient;
  const savedSecret = process.env.INTERNAL_API_SECRET;

  before(() => {
    assertLocal(TEST_URL!);
    assertLocal(APP_URL!);
    process.env.DATABASE_URL = APP_URL;
    process.env.INTERNAL_API_SECRET = `web:${randomBytes(32).toString("base64")}`;
  });

  after(async () => {
    if (savedSecret === undefined) delete process.env.INTERNAL_API_SECRET;
    else process.env.INTERNAL_API_SECRET = savedSecret;
    await owner?.$disconnect();
    const { prisma } = await import("@/lib/prisma");
    await prisma.$disconnect();
  });

  it("laptop tab → sibling tab (no refetch) → phone (one refetch) → phone reload", async () => {
    const db = await import("@repo/db");
    owner = new db.PrismaClient({ datasourceUrl: TEST_URL });
    const harness = await import("../../test/helpers/route-harness");
    const route = (await import("@/app/api/me/preferences/route")) as unknown as Record<"GET" | "PATCH", import("@/lib/api/route").RouteHandler>;
    const { setPrefsEmitTransport } = await import("@/lib/prefs/emit.server");
    const { getPlayPrefs } = await import("@/lib/data/prefs");
    const { ok } = await import("@repo/contracts/http/envelope");
    const { PrefsData } = await import("@repo/contracts/http/preferences");
    const { PREFS_PATCH_DEBOUNCE_MS } = await import("@repo/contracts/http/play-paths");
    const { createPrefsStore, setPlayPref } = await import("@/lib/prefs/store");
    const { createPrefsSync } = await import("@/lib/prefs/sync");

    // A real member row.
    const run = `${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
    const ref = `c${run}sync`.slice(0, 25).padEnd(25, "0");
    const rows = await owner.$queryRaw<{ id: bigint }[]>(db.Prisma.sql`
      INSERT INTO users ("referenceId", code, "googleId", email, name, "updatedAt")
      VALUES (${ref}, ${`p9hs${run}`.slice(0, 20)}, ${`google-p9hs-${run}`}, ${`p9hs-${run}@test.invalid`}, 'sync_member', (now() AT TIME ZONE 'UTC'))
      RETURNING id`);
    const member = { id: rows[0]!.id, ref, name: "sync_member" };
    const viewer = harness.viewerFixture({ id: member.id, ref, user: { ref, name: member.name } });

    // The socket's user room, at the emit transport: each emit body is fanned out to the open tabs after the response.
    const emitted: number[] = [];
    const restoreTransport = setPrefsEmitTransport(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { targets: { userRef: string }[]; data: { version: number } };
      assert.deepEqual(body.targets, [{ userRef: ref }]);
      emitted.push(body.data.version);
      return new Response(JSON.stringify({ delivered: 1 }), { status: 202 });
    });

    const calls: { method: "GET" | "PATCH"; device: string }[] = [];
    async function http(method: "GET" | "PATCH", device: string, body?: unknown) {
      calls.push({ method, device });
      const t = harness.installTestDeps({ userId: `user_${ref}`, viewer, env: { ROUTE_VALIDATE_RESPONSES: "1" }, clock: Date.now() });
      let afterTasks: (() => unknown)[] = [];
      try {
        const res = await route[method](
          harness.request("/api/me/preferences", { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }),
          harness.noParams(),
        );
        assert.equal(res.status, 200, await res.clone().text());
        afterTasks = t.recorded.afterTasks.splice(0);
        return ok(PrefsData).parse(await res.json()).data;
      } finally {
        t.restore();
        // Next runs after() once the response is sent.
        const ta = harness.installTestDeps({ env: { NODE_ENV: "test", NEXT_PUBLIC_APP_ENV: "test" } });
        try {
          for (const task of afterTasks) await task();
        } finally {
          ta.restore();
        }
      }
    }

    // Manual debounce clock shared by the tabs.
    const due: { at: number; fn: () => void; id: number }[] = [];
    let clock = 0;
    let seq = 0;
    const timers = {
      set: (fn: () => void, ms: number) => {
        seq += 1;
        due.push({ at: clock + ms, fn, id: seq });
        return seq;
      },
      clear: (h: unknown) => {
        const i = due.findIndex((d) => d.id === h);
        if (i >= 0) due.splice(i, 1);
      },
    };
    const advance = (ms: number) => {
      clock += ms;
      for (const d of [...due].filter((x) => x.at <= clock)) {
        due.splice(due.indexOf(d), 1);
        d.fn();
      }
    };
    const settle = async () => {
      for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    };
    /** Waits for a condition the real database round trips make true (5 s at most). */
    const until = async (what: string, cond: () => boolean) => {
      const deadline = Date.now() + 5_000;
      while (!cond()) {
        if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
        await new Promise((r) => setTimeout(r, 10));
      }
    };

    const channelName = `rc-prefs-int-${randomUUID()}`;
    const open = async (device: string, channel: boolean) => {
      const store = createPrefsStore(ref, await getPlayPrefs({ id: member.id }));
      const sync = createPrefsSync(store, {
        send: (b) => http("PATCH", device, b),
        fetch: () => http("GET", device),
        channel: channel ? () => new BroadcastChannel(channelName) as unknown as import("./sync").PrefsChannel : undefined,
        timers,
        storage: null,
      });
      return { store, sync };
    };

    const laptop1 = await open("laptop", true);
    const laptop2 = await open("laptop", true);
    const phone = await open("phone", false);
    try {
      assert.deepEqual(laptop1.store.getState().play, {});
      assert.equal(laptop1.store.getState().version, 0);

      // The slider moves on the laptop's first tab (three stops in a row: one PATCH).
      setPlayPref(laptop1.store, "botStrength", 1200, null);
      setPlayPref(laptop1.store, "botStrength", 1600, null);
      setPlayPref(laptop1.store, "lastTab", "bot", null);
      await settle();
      assert.equal(laptop2.store.getState().play.botStrength, 1600, "the sibling tab shows it before the PATCH");
      advance(PREFS_PATCH_DEBOUNCE_MS - 1);
      await settle();
      assert.deepEqual(calls.slice(), [], "nothing before 500 ms after the last change");
      advance(1);
      await until("the PATCH answer in both laptop tabs", () => laptop1.store.getState().version === 1 && laptop2.store.getState().version === 1);
      await until("the after() emit", () => emitted.length === 1);
      assert.deepEqual(calls.slice(), [{ method: "PATCH", device: "laptop" }]);
      assert.deepEqual(emitted, [1], "prefs:updated {version: 1} after the response");
      assert.equal(laptop1.store.getState().version, 1);
      assert.equal(laptop2.store.getState().version, 1, "the sibling took the saved version over BroadcastChannel");

      // The user room delivers the event to every open tab of the member.
      const refetched = await Promise.all([laptop1, laptop2, phone].map((t) => t.sync.onRemoteVersion(emitted[0]!)));
      await settle();
      assert.deepEqual(refetched, [false, false, true], "only the other device refetches");
      assert.deepEqual(
        calls.filter((c) => c.method === "GET"),
        [{ method: "GET", device: "phone" }],
        "no GET from the laptop's tabs",
      );
      assert.deepEqual(phone.store.getState().play, { botStrength: 1600, lastTab: "bot" });
      assert.equal(phone.store.getState().version, 1);

      // The phone reloads: a new store from the server render shows the laptop's change.
      const reloaded = await open("phone", false);
      try {
        assert.deepEqual(reloaded.store.getState().play, { botStrength: 1600, lastTab: "bot" });
        assert.equal(reloaded.store.getState().version, 1);
      } finally {
        reloaded.sync.dispose();
      }
      const stored = await owner.$queryRaw<{ prefs: unknown; version: number }[]>(db.Prisma.sql`
        SELECT prefs, "prefsVersion" AS version FROM user_settings WHERE "userId" = ${member.id}`);
      assert.deepEqual(stored[0], { prefs: { v: 1, play: { botStrength: 1600, lastTab: "bot" } }, version: 1 });
    } finally {
      for (const t of [laptop1, laptop2, phone]) t.sync.dispose();
      restoreTransport();
    }
  });
});
