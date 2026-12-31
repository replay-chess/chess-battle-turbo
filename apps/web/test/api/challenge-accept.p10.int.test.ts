/**
 * P10 on P9's CHL-3 `POST /api/challenges/{code}/accept` (phase-10 plan §7.4, §8.11; build plan P10-WP3A "P9 edit:
 * block check + CHALLENGE producer"), through the real routes on a real Postgres as `replay_app`, with `account-v3`
 * evaluated for real per member (the test-hook flag override):
 *
 *   blocks     a block either way between the link's creator and the accepter → 410 gone `creator_unavailable` (the
 *              block is never revealed), no game, the link still open; unblocked, the same accept succeeds
 *   CHALLENGE  after the response the creator (absent, a push device, default switches) gets one CHALLENGE row naming
 *              the accepter, its drain row and the kick; the accepter's repeat (replayed) writes nothing more
 *   flag off   with `account-v3` off the accept behaves as P9 shipped it and no notification row is written
 *
 * The link is created by P9's own create route (CHL-1). Members are real `users` rows. Skipped unless TEST_DATABASE_URL
 * is set. Loopback hosts only.
 */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import * as nodeModule from "node:module";
import { after, before, describe, it } from "node:test";
import { ChallengeAcceptData, ChallengeCreateData } from "@repo/contracts/http/challenges";
import { ErrorEnvelope, ok } from "@repo/contracts/http/envelope";
import type { PrismaClient } from "@repo/db";
import type { RouteHandler } from "@/lib/api/route";
import type { Viewer } from "@/lib/auth/viewer";
import { installTestDeps, noParams, request } from "../helpers/route-harness";

const STUB = "data:text/javascript,export%20%7B%7D";
if (typeof nodeModule.registerHooks === "function") {
  nodeModule.registerHooks({
    resolve: (specifier, context, next) => (specifier === "server-only" ? { url: STUB, shortCircuit: true } : next(specifier, context)),
  });
}

const TEST_URL = process.env.TEST_DATABASE_URL;
const APP_URL = process.env.TEST_APP_DATABASE_URL ?? TEST_URL;

function assertLocal(url: string): void {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(host)) throw new Error(`refusing to run against ${host}: use a local Postgres`);
}

type Handlers = { POST?: RouteHandler };
type Who = { id: bigint; ref: string; name: string; clerk: string };

const run = `${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
let n = 0;
const ENV_KEYS = ["DATABASE_URL", "NEXT_PUBLIC_APP_ENV", "ALLOW_TEST_HOOKS", "FLAGS_OVERRIDE", "ANALYSIS_WORKER_URL", "INTERNAL_API_SECRET", "NEXT_PUBLIC_WEBSOCKET_URL", "NEXT_PUBLIC_SITE_URL", "BILLING_PAYWALL"] as const;

describe("CHL-3 accept with P10's blocks and CHALLENGE notification (Postgres)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  const onlineRefs = new Set<string>();
  const presenceAsked: string[] = [];
  let owner!: PrismaClient;
  let H!: { create: Handlers; accept: Handlers };
  let viewerOf!: (who: Who) => Promise<Viewer>;
  const restores: (() => void)[] = [];
  const kicks: { runAt: string; reason: string }[] = [];
  const members: Who[] = [];
  const saved: Partial<Record<(typeof ENV_KEYS)[number], string>> = {};

  before(async () => {
    assertLocal(TEST_URL!);
    assertLocal(APP_URL!);
    for (const k of ENV_KEYS) saved[k] = process.env[k];
    process.env.DATABASE_URL = APP_URL;
    process.env.NEXT_PUBLIC_APP_ENV = "test";
    process.env.ALLOW_TEST_HOOKS = "1";
    process.env.FLAGS_OVERRIDE = "account-v3:on";
    process.env.ANALYSIS_WORKER_URL = "http://127.0.0.1:5998";
    process.env.INTERNAL_API_SECRET = `web:${randomBytes(32).toString("base64")},webwk:${randomBytes(32).toString("base64")}`;
    process.env.NEXT_PUBLIC_WEBSOCKET_URL = "http://127.0.0.1:1";
    process.env.NEXT_PUBLIC_SITE_URL = "https://replay-chess-dev.example.test";
    process.env.BILLING_PAYWALL = "on";
    const db = await import("@repo/db");
    owner = db.createPrismaClient({ datasourceUrl: TEST_URL });
    const appDb = (await import("@/lib/prisma")).prisma;
    const { readViewerRecordById, toViewer } = await import("@/lib/auth/viewer");
    const { getProductCatalog } = await import("@/lib/billing/products");
    viewerOf = async (who) => {
      const record = await readViewerRecordById(appDb, who.id);
      assert.ok(record, `viewer row ${who.name}`);
      return toViewer(record, { now: new Date(), paywallEnabled: true, catalog: getProductCatalog(true) });
    };
    H = {
      create: (await import("@/app/api/challenges/route")) as Handlers,
      accept: (await import("@/app/api/challenges/[code]/accept/route")) as Handlers,
    };
    const data = await import("@/lib/data/challenges");
    restores.push(data.setChallengePurger({ page: () => undefined, cdn: async () => undefined }));
    restores.push(data.setChallengeCreateFlag(async () => true));
    restores.push(data.setChallengeEmitFetch((async () => new Response(JSON.stringify({ delivered: 0 }), { status: 202 })) as typeof fetch));
    restores.push(data.setChallengeEventSink(async () => undefined));
    // The socket's `/internal/presence` (FIX-1, verify-1 M7), answered from the refs this file marks online.
    const { setPresenceTransport } = await import("@/lib/presence/online.server");
    restores.push(
      setPresenceTransport((async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body)) as { userRefs: string[] };
        presenceAsked.push(...body.userRefs);
        return new Response(JSON.stringify({ v: 1, online: body.userRefs.filter((r) => onlineRefs.has(r)) }), { status: 200 });
      }) as typeof fetch),
    );
    const { setKickTransport } = await import("@/lib/services/analysis/kick");
    restores.push(
      setKickTransport(async (_url, init) => {
        const b = JSON.parse(String(init.body)) as { runAt: string; reason: string };
        kicks.push({ runAt: b.runAt, reason: b.reason });
        return new Response(JSON.stringify({ draining: false, nextRunAt: null }), { status: 202 });
      }),
    );
  });

  after(async () => {
    for (const r of restores.splice(0).reverse()) r();
    if (members.length) {
      const ids = members.map((m) => m.id);
      await owner.$executeRawUnsafe(`DELETE FROM user_blocks WHERE "blockerId" = ANY($1::bigint[]) OR "blockedId" = ANY($1::bigint[])`, ids);
      await owner.$executeRawUnsafe(`DELETE FROM challenges WHERE "creatorId" = ANY($1::bigint[])`, ids);
      await owner.$executeRawUnsafe(
        `DELETE FROM games WHERE id IN (SELECT "gameId" FROM game_players WHERE "userId" = ANY($1::bigint[]))`,
        ids,
      );
      await owner.$executeRawUnsafe(`DELETE FROM jobs WHERE "userId" = ANY($1::bigint[])`, ids);
      await owner.$executeRawUnsafe(`DELETE FROM users WHERE id = ANY($1::bigint[])`, ids);
    }
    await owner?.$disconnect();
    await (await import("@/lib/prisma")).prisma.$disconnect();
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  async function member(label: string, opts: { device?: boolean } = {}): Promise<Who> {
    n += 1;
    const ref = `cp10c${run}${String(n).padStart(3, "0")}`.slice(0, 25).padEnd(25, "0");
    const name = `${label}_${n}`;
    const clerk = `user_p10c_${run}_${n}`;
    const rows = await owner.$queryRawUnsafe<{ id: bigint }[]>(
      `INSERT INTO users ("referenceId", code, "googleId", email, name, "timeZone", "subscriptionId", "subscriptionStatus", "currentPeriodEnd",
                          "onboardedAt", "onboardingStep", "updatedAt")
       VALUES ($1, $2, $3, $4, $5, 'Asia/Kolkata', $6, 'active', (now() AT TIME ZONE 'UTC') + interval '20 days',
               (now() AT TIME ZONE 'UTC'), 'DONE', (now() AT TIME ZONE 'UTC')) RETURNING id`,
      ref,
      `p10c${run}${n}`.slice(0, 20),
      clerk,
      `p10c-${label}-${run}-${n}@test.invalid`,
      name,
      `sub_p10c_${run}_${n}`,
    );
    const who = { id: rows[0]!.id, ref, name, clerk };
    members.push(who);
    if (opts.device) {
      await owner.$executeRawUnsafe(
        `INSERT INTO push_subscriptions ("referenceId", "userId", endpoint, p256dh, auth, platform, "createdAt")
         VALUES ($1, $2, $3, 'k', 'a', 'android', now())`,
        `cpc${run}${n}`.padEnd(25, "0").slice(0, 25),
        who.id,
        `https://push.example.test/${run}/${n}`,
      );
    }
    return who;
  }

  async function call(h: Handlers, path: string, who: Who, params: Record<string, string>, headers: Record<string, string> = {}, body: unknown = {}) {
    const t = installTestDeps({ userId: who.clerk, viewer: await viewerOf(who), env: { ROUTE_VALIDATE_RESPONSES: "1", BILLING_PAYWALL: "on" }, clock: Date.now() });
    try {
      const res = await h.POST!(request(path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }), noParams(params));
      return { res, recorded: t.recorded };
    } finally {
      t.restore();
    }
  }

  async function runAfter(recorded: { afterTasks: (() => unknown)[] }) {
    const t = installTestDeps({ clock: Date.now() });
    try {
      for (const task of recorded.afterTasks.splice(0)) await task();
    } finally {
      t.restore();
    }
  }

  async function link(creator: Who): Promise<string> {
    const { res } = await call(H.create, "/api/challenges", creator, {}, { "Idempotency-Key": randomUUID() }, { startFrom: "start", tc: "5+3", color: "white", rated: true });
    assert.equal(res.status, 201, await res.clone().text());
    return ok(ChallengeCreateData).parse(await res.json()).data.code;
  }
  const accept = (code: string, who: Who) => call(H.accept, `/api/challenges/${code}/accept`, who, { code });
  const challengeRow = async (code: string) =>
    (await owner.$queryRawUnsafe<{ status: string; gameId: bigint | null }[]>(`SELECT status::text AS status, "gameId" FROM challenges WHERE code = $1`, code))[0]!;
  const notes = (who: Who) =>
    owner.$queryRawUnsafe<{ kind: string; body: string; url: string | null; pushStatus: string; emailStatus: string; dedupeKey: string; runAt: Date }[]>(
      `SELECT kind::text AS kind, body, url, "pushStatus"::text AS "pushStatus", "emailStatus"::text AS "emailStatus", "dedupeKey", "runAt"
         FROM notifications WHERE "userId" = $1 ORDER BY id`,
      who.id,
    );

  it("a block either way → 410 creator_unavailable with no game; unblocked the same accept succeeds", async () => {
    const creator = await member("creator");
    const accepter = await member("accepter");
    const code = await link(creator);
    for (const [blocker, blocked] of [
      [creator, accepter],
      [accepter, creator],
    ] as const) {
      await owner.$executeRawUnsafe(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2)`, blocker.id, blocked.id);
      const { res } = await accept(code, accepter);
      assert.equal(res.status, 410, await res.clone().text());
      const body = ErrorEnvelope.parse(await res.json());
      assert.equal(body.error.code, "gone");
      assert.deepEqual(body.error.details, { reason: "creator_unavailable" }, "the block itself is never revealed");
      assert.equal((await challengeRow(code)).gameId, null, "no game");
      await owner.$executeRawUnsafe(`DELETE FROM user_blocks WHERE "blockerId" = $1`, blocker.id);
    }
    const { res } = await accept(code, accepter);
    assert.equal(res.status, 200, await res.clone().text());
    assert.ok((await challengeRow(code)).gameId);
  });

  it("the absent creator gets one CHALLENGE row after the response; a replayed accept writes nothing more", async () => {
    const creator = await member("maker", { device: true });
    const accepter = await member("Martin");
    const code = await link(creator);
    kicks.length = 0;
    const { res, recorded } = await accept(code, accepter);
    assert.equal(res.status, 200, await res.clone().text());
    const data = ok(ChallengeAcceptData).parse(await res.json()).data;
    assert.deepEqual(await notes(creator), [], "nothing before the after() tasks run");
    await runAfter(recorded);
    const rows = await notes(creator);
    assert.equal(rows.length, 1);
    assert.deepEqual(
      [rows[0]!.kind, rows[0]!.body, rows[0]!.pushStatus, rows[0]!.emailStatus],
      ["CHALLENGE", `${accepter.name} accepted your challenge. The game is starting.`, "PENDING", "SKIPPED"],
    );
    assert.ok(rows[0]!.url?.includes(data.gameRef), `the row opens the game (${rows[0]!.url})`);
    assert.equal(kicks.at(-1)?.reason, "notify");
    const drains = await owner.$queryRawUnsafe<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM jobs WHERE kind = 'NOTIFY_DISPATCH' AND status = 'QUEUED' AND "dedupeKey" = $1`,
      `notify-drain:${rows[0]!.runAt.toISOString().slice(0, 16)}`,
    );
    assert.equal(drains[0]!.n, 1, "the drain row at the row's runAt");

    const again = await accept(code, accepter);
    assert.equal(again.res.status, 200);
    await runAfter(again.recorded);
    assert.equal((await notes(creator)).length, 1);
    assert.deepEqual(await notes(accepter), []);
  });

  it("a creator with a live socket (watching the link page) gets no CHALLENGE row: they see the game start", async () => {
    const creator = await member("watcher", { device: true });
    const accepter = await member("Nadia");
    const code = await link(creator);
    onlineRefs.add(creator.ref);
    try {
      const { res, recorded } = await accept(code, accepter);
      assert.equal(res.status, 200, await res.clone().text());
      await runAfter(recorded);
      assert.ok(presenceAsked.includes(creator.ref), "the socket was asked about the creator");
      assert.deepEqual(await notes(creator), []);
    } finally {
      onlineRefs.delete(creator.ref);
    }
  });

  it("account-v3 off: the accept is P9's and no notification is written", async () => {
    const creator = await member("plain", { device: true });
    const accepter = await member("guest");
    const code = await link(creator);
    process.env.FLAGS_OVERRIDE = "account-v3:off";
    try {
      const { res, recorded } = await accept(code, accepter);
      assert.equal(res.status, 200, await res.clone().text());
      await runAfter(recorded);
      assert.deepEqual(await notes(creator), []);
    } finally {
      process.env.FLAGS_OVERRIDE = "account-v3:on";
    }
  });
});
