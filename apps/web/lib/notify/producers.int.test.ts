/**
 * The web producers on a real Postgres (phase-10 plan §7.5, §7.7, §8.9, §8.11, §8.17; build plan rule 4 "server
 * producers check the flag per user"), as `replay_app`, with `account-v3` evaluated for real per member through the
 * test-hook flag override:
 *
 *   flag off          no producer writes anything (TRIAL_ENDING, PAYMENT_FAILED, ACCOUNT, CHALLENGE, TEST, milestones)
 *   TRIAL_ENDING      one row at trialEndsAt − 48 h (copy with the date and the monthly/yearly price), its drain row at
 *                     the same instant, the kick with that runAt; idempotent; a cancelled trial gets none
 *   backstop task     inserts the missing reminder of a trial ending in 24–72 h once (a second run inserts nothing)
 *   PAYMENT_FAILED    `payfail:<paymentId>` once; push only with a device, email always
 *   ACCOUNT           email only, `account:<template>:<id>`
 *   CHALLENGE         to the link's creator per their switches (push on by default, needs a device); blocks either way
 *                     are seen by the accept path's check
 *   milestones        one debounced MILESTONES_EVALUATE per member (`ms:<userId>`, +60 s)
 *
 * Members are real `users` rows. Skipped unless TEST_DATABASE_URL is set. Loopback hosts only.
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
}

const TEST_URL = process.env.TEST_DATABASE_URL;
const APP_URL = process.env.TEST_APP_DATABASE_URL ?? TEST_URL;
const HOUR = 3_600_000;

function assertLocal(url: string): void {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(host)) throw new Error(`refusing to run against ${host}: use a local Postgres`);
}

type Member = { id: bigint; ref: string };
const run = `${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
let n = 0;

describe("P10 web producers (Postgres)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let owner!: import("@repo/db").PrismaClient;
  let P!: typeof import("./producers.server");
  let prisma!: import("@repo/db").PrismaClient;
  const kicks: { runAt: string; reason: string }[] = [];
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
    process.env.ANALYSIS_WORKER_URL = "http://127.0.0.1:5997";
    process.env.INTERNAL_API_SECRET = `webwk:${randomBytes(32).toString("base64")}`;
    const db = await import("@repo/db");
    owner = new db.PrismaClient({ datasourceUrl: TEST_URL });
    P = await import("./producers.server");
    prisma = (await import("@/lib/prisma")).prisma;
    const { setKickTransport } = await import("@/lib/services/analysis/kick");
    restoreKick = setKickTransport(async (_url, init) => {
      const b = JSON.parse(String(init.body)) as { runAt: string; reason: string };
      kicks.push({ runAt: b.runAt, reason: b.reason });
      return new Response(JSON.stringify({ draining: false, nextRunAt: null }), { status: 202 });
    });
  });

  after(async () => {
    restoreKick?.();
    if (members.length) {
      const ids = members.map((m) => m.id);
      await owner.$executeRawUnsafe(`DELETE FROM jobs WHERE "userId" = ANY($1::bigint[])`, ids);
      await owner.$executeRawUnsafe(`DELETE FROM users WHERE id = ANY($1::bigint[])`, ids);
    }
    await owner?.$disconnect();
    await prisma?.$disconnect();
    for (const k of ["DATABASE_URL", "NEXT_PUBLIC_APP_ENV", "ALLOW_TEST_HOOKS", "FLAGS_OVERRIDE", "ANALYSIS_WORKER_URL", "INTERNAL_API_SECRET"]) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  async function member(opts: { trial?: { endsInH: number; cancelled?: boolean; yearly?: boolean }; device?: boolean } = {}): Promise<Member> {
    n += 1;
    const ref = `c${run}p${String(n).padStart(3, "0")}`.slice(0, 25).padEnd(25, "0");
    const rows = await owner.$queryRawUnsafe<{ id: bigint }[]>(
      `INSERT INTO users ("referenceId", code, "googleId", email, name, "timeZone", "subscriptionStatus", "currentPeriodEnd",
                          "trialStartedAt", "trialEndsAt", "cancelAtPeriodEnd", "planInterval", "updatedAt")
       VALUES ($1, $2, $3, $4, 'Producer Member', 'Europe/Berlin', 'active', (now() AT TIME ZONE 'UTC') + interval '20 days',
               CASE WHEN $5::int IS NULL THEN NULL ELSE (now() AT TIME ZONE 'UTC') - interval '5 days' END,
               CASE WHEN $5::int IS NULL THEN NULL ELSE (now() AT TIME ZONE 'UTC') + ($5::int * interval '1 hour') END,
               $6, $7, (now() AT TIME ZONE 'UTC')) RETURNING id`,
      ref,
      `p10w${run}${n}`.slice(0, 20),
      `google-p10w-${run}-${n}`,
      `p10w-${run}-${n}@test.invalid`,
      opts.trial ? opts.trial.endsInH : null,
      opts.trial?.cancelled === true,
      opts.trial?.yearly ? "year" : "month",
    );
    const m = { id: rows[0]!.id, ref };
    members.push(m);
    if (opts.device) {
      await owner.$executeRawUnsafe(
        `INSERT INTO push_subscriptions ("referenceId", "userId", endpoint, p256dh, auth, platform, "createdAt")
         VALUES ($1, $2, $3, 'k', 'a', 'web', now())`,
        `cpd${run}${n}`.padEnd(25, "0").slice(0, 25),
        m.id,
        `https://push.example.test/${run}/${n}`,
      );
    }
    return m;
  }

  const notes = (m: Member) =>
    owner.$queryRawUnsafe<{ kind: string; dedupeKey: string; title: string; body: string; pushStatus: string; emailStatus: string; runAt: Date; data: Record<string, unknown> | null }[]>(
      `SELECT kind::text AS kind, "dedupeKey", title, body, "pushStatus"::text AS "pushStatus", "emailStatus"::text AS "emailStatus", "runAt", data
         FROM notifications WHERE "userId" = $1 ORDER BY id`,
      m.id,
    );
  const drainAt = async (runAt: Date) =>
    (await owner.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM jobs WHERE "dedupeKey" = $1 AND status = 'QUEUED'`, `notify-drain:${runAt.toISOString().slice(0, 16)}`))[0]!.n;

  it("flag off: no producer writes anything", async () => {
    const m = await member({ trial: { endsInH: 60 }, device: true });
    process.env.FLAGS_OVERRIDE = "account-v3:off";
    try {
      const now = new Date();
      const results = [
        await P.scheduleTrialEnding(prisma, { userId: m.id, now }),
        await P.notifyPaymentFailed(prisma, { userId: m.id, paymentId: `pay_${run}_off`, now }),
        await P.notifyAccount(prisma, { userId: m.id, template: "export_ready", dedupeId: `x${run}`, now }),
        await P.notifyChallengeAccepted(prisma, { creatorRef: m.ref, byName: "Rival", code: `OFF${run}`, gameRef: "cgame", now }),
        await P.createTestNotification(prisma, { userId: m.id, subscriptionRef: "csub", now }),
        await P.enqueueMilestones(prisma, { userId: m.id, trigger: "session", now }),
      ];
      assert.deepEqual(results.map((r) => r.skipped), Array(6).fill("flag_off"));
      assert.deepEqual(await notes(m), []);
      const jobs = await owner.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM jobs WHERE "userId" = $1 OR "dedupeKey" = $2`, m.id, `ms:${m.id}`);
      assert.deepEqual(jobs, []);
    } finally {
      process.env.FLAGS_OVERRIDE = "account-v3:on";
    }
  });

  it("TRIAL_ENDING: one row at trialEndsAt − 48 h with its drain row and the kick; idempotent; yearly price; cancelled → none", async () => {
    kicks.length = 0;
    const m = await member({ trial: { endsInH: 60 }, device: true });
    const now = new Date();
    const first = await P.scheduleTrialEnding(prisma, { userId: m.id, now });
    assert.equal(first.created, true);
    const [row] = await notes(m);
    const [user] = await owner.$queryRawUnsafe<{ trialEndsAt: Date }[]>(`SELECT "trialEndsAt" FROM users WHERE id = $1`, m.id);
    assert.equal(row!.runAt.getTime(), user!.trialEndsAt.getTime() - 48 * HOUR);
    assert.equal(row!.kind, "TRIAL_ENDING");
    assert.match(row!.dedupeKey, new RegExp(`^trial_ending:${m.ref}:\\d{4}-\\d{2}-\\d{2}$`));
    assert.match(row!.title, /^Your trial ends on \d{1,2} \w{3} \d{4}$/);
    assert.match(row!.body, /we charge \$4\.99 for Coaching unless you cancel/);
    assert.deepEqual([row!.pushStatus, row!.emailStatus], ["PENDING", "PENDING"]);
    assert.equal(await drainAt(row!.runAt), 1);
    assert.deepEqual(kicks, [{ runAt: row!.runAt.toISOString(), reason: "notify" }]);
    assert.equal((await P.scheduleTrialEnding(prisma, { userId: m.id, now })).skipped, "exists");
    assert.equal((await notes(m)).length, 1);

    const yearly = await member({ trial: { endsInH: 30, yearly: true } });
    await P.scheduleTrialEnding(prisma, { userId: yearly.id, now });
    const [y] = await notes(yearly);
    assert.match(y!.body, /\$50 for Coaching/);
    assert.equal(y!.pushStatus, "SKIPPED", "no device: email only");
    assert.ok(y!.runAt.getTime() >= now.getTime() - 1000, "less than 48 h left: due now");

    const cancelled = await member({ trial: { endsInH: 60, cancelled: true } });
    assert.equal((await P.scheduleTrialEnding(prisma, { userId: cancelled.id, now })).skipped, "not_trialing");
  });

  it("the trial-reminder-backstop task inserts a missing reminder once", async () => {
    const m = await member({ trial: { endsInH: 50 } });
    const { runTrialBackstop, trialBackstopCandidatesSql } = await import("@/lib/cron/tasks/trial-reminder-backstop");
    const deps = {
      candidates: async (now: Date) =>
        (await prisma.$queryRaw<{ id: bigint }[]>(trialBackstopCandidatesSql(now))).map((r) => BigInt(r.id)).filter((id) => members.some((x) => x.id === id)),
      schedule: (userId: bigint, now: Date) => P.scheduleTrialEnding(prisma, { userId, now }, { kick: false }),
    };
    const ctx = { now: new Date(), clock: () => 0, deadlineMs: 1 };
    const first = await runTrialBackstop(ctx, deps);
    assert.ok(first.detail.candidates >= 1);
    assert.equal((await notes(m)).filter((r) => r.kind === "TRIAL_ENDING").length, 1);
    const second = await runTrialBackstop(ctx, deps);
    assert.equal(second.count, 0, "nothing missing on the second run");
    assert.equal((await notes(m)).filter((r) => r.kind === "TRIAL_ENDING").length, 1);
  });

  it("PAYMENT_FAILED once per payment (push with a device, email always); ACCOUNT is email only", async () => {
    const m = await member({ device: true });
    const bare = await member();
    const now = new Date();
    assert.equal((await P.notifyPaymentFailed(prisma, { userId: m.id, paymentId: `pay_${run}`, now })).created, true);
    assert.equal((await P.notifyPaymentFailed(prisma, { userId: m.id, paymentId: `pay_${run}`, now })).skipped, "exists");
    await P.notifyPaymentFailed(prisma, { userId: bare.id, paymentId: `pay_${run}_b`, now });
    const [pf] = await notes(m);
    assert.deepEqual([pf!.dedupeKey, pf!.pushStatus, pf!.emailStatus], [`payfail:pay_${run}`, "PENDING", "PENDING"]);
    assert.deepEqual([(await notes(bare))[0]!.pushStatus, (await notes(bare))[0]!.emailStatus], ["SKIPPED", "PENDING"]);
    await P.notifyAccount(prisma, { userId: m.id, template: "export_ready", dedupeId: `exp${run}`, now, data: { expiresOn: "9 Dec 2026" } });
    const acc = (await notes(m)).find((r) => r.kind === "ACCOUNT")!;
    assert.deepEqual([acc.dedupeKey, acc.pushStatus, acc.emailStatus], [`account:export_ready:exp${run}`, "SKIPPED", "PENDING"]);
    assert.deepEqual(acc.data, { template: "export_ready", expiresOn: "9 Dec 2026" });
  });

  it("CHALLENGE to the creator per their switches; blocks either way are seen by the accept check", async () => {
    const creator = await member({ device: true });
    const accepter = await member();
    const now = new Date();
    const code = `C${run}`.slice(0, 12).toUpperCase();
    const out = await P.notifyChallengeAccepted(prisma, { creatorRef: creator.ref, byName: "Martin K", code, gameRef: "cgame00000000000000000001", now });
    assert.equal(out.created, true);
    const [c] = await notes(creator);
    assert.deepEqual([c!.kind, c!.body, c!.pushStatus, c!.emailStatus], ["CHALLENGE", "Martin K accepted your challenge. The game is starting.", "PENDING", "SKIPPED"]);
    assert.equal((await P.notifyChallengeAccepted(prisma, { creatorRef: accepter.ref, byName: "x", code: `${code}B`, gameRef: "cg", now })).skipped, "no_channel", "no device, email off by default");
    assert.equal((await P.notifyChallengeAccepted(prisma, { creatorRef: creator.ref, byName: "x", code: `${code}C`, gameRef: "cg", now, creatorOnline: true })).created, false);

    // The link itself, written by P9's own create use case (the hub's "Challenge a friend").
    const { createChallenge } = await import("@repo/domain/play/createChallenge");
    const { challengeDeps } = await import("@/lib/data/challenges");
    const { rawDb, rawTransaction } = await import("@/lib/games/snapshot.server");
    const link = await createChallenge(rawDb(prisma), { creatorId: creator.id, body: { startFrom: "start", tc: "5+0", color: "random", rated: true } }, {
      ...challengeDeps(),
      origin: "http://localhost:4000",
      transaction: rawTransaction(prisma),
    });
    const linkCode = link.data.code;
    assert.equal(await P.challengeBlocked(prisma, linkCode, accepter.id), false);
    await owner.$executeRawUnsafe(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2)`, accepter.id, creator.id);
    assert.equal(await P.challengeBlocked(prisma, linkCode, accepter.id), true, "the accepter blocked the creator");
    await owner.$executeRawUnsafe(`DELETE FROM user_blocks WHERE "blockerId" = $1`, accepter.id);
    await owner.$executeRawUnsafe(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2)`, creator.id, accepter.id);
    assert.equal(await P.challengeBlocked(prisma, linkCode, accepter.id), true, "the creator blocked the accepter");
    await owner.$executeRawUnsafe(`DELETE FROM user_blocks WHERE "blockerId" = $1`, creator.id);
  });

  it("enqueueMilestones: one debounced MILESTONES_EVALUATE per member, the kick with its runAt", async () => {
    kicks.length = 0;
    const m = await member();
    const now = new Date();
    const a = await P.enqueueMilestones(prisma, { userId: m.id, trigger: "session", now });
    const b = await P.enqueueMilestones(prisma, { userId: m.id, trigger: "session", now: new Date(now.getTime() + 10_000) });
    assert.equal(a.created, true);
    assert.equal(b.created, false);
    const jobs = await owner.$queryRawUnsafe<{ status: string; runAt: Date; trigger: string }[]>(
      `SELECT status::text AS status, "runAt", payload->>'trigger' AS trigger FROM jobs WHERE "dedupeKey" = $1`,
      `ms:${m.id}`,
    );
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0]!.runAt.getTime(), now.getTime() + 70_000, "debounced to the later trigger + 60 s");
    assert.equal(kicks.at(-1)?.reason, "milestones");
  });
});
