/**
 * Plants the notify-burst run (phase-10 plan §9.7 `notify-burst.ts` "1,000 synthetic MISTAKES_DUE rows to fake push
 * endpoints", §7.8 NOTIFY_DISPATCH, §9.1 "Dispatcher drain"). Through the product's own statements, on the target
 * database:
 *   - `--members` perf members `perf-notify-<n>@perf.replaychess.invalid` (created when missing: an active membership for
 *     30 days, no Clerk account: nothing here signs in), each with quiet hours off (prefs.notifications.quietHours) so
 *     the burst is not deferred by the members' night, and ONE push subscription whose endpoint is the mock push
 *     service (`<endpoint>/push/<n>`, perf/k6/setup/push-mock.ts) with a real P-256 key (the worker encrypts to it);
 *   - `--rows` MISTAKES_DUE notifications spread over them, push PENDING / email SKIPPED, due at now + `--lead` seconds,
 *     written with the worker's `insertNotificationsStatement` (one statement per 500 rows) and the NOTIFY_DISPATCH row
 *     of that minute (`dispatchJobStatement`);
 *   - the worker is woken for that runAt with the web's signed kick (kid `webwk`, KICK_PATH) when ANALYSIS_WORKER_URL
 *     and INTERNAL_API_SECRET are set; otherwise it picks the row up at its next wake.
 * Prints the due instant (epoch ms) for k6's NOTIFY_DUE_AT_MS, never a secret. Re-running adds a new burst (fresh
 * dedupe keys); `--cleanup` deletes the perf members, their notifications and subscriptions instead.
 * Since FIX-1 (verify-1 security F1) a worker with APP_ENV dev or production sends only to the real push services, so
 * the burst's mock push service is reachable only from a worker with APP_ENV test or local (a local stack).
 * Guards: the database must be a local Postgres or the Neon dev endpoint (assertFixtureTarget), APP_ENV never
 * production, and the endpoint must be http(s) on a loopback host or the dev VM's (a real push service is refused).
 *
 *   npx tsx perf/k6/setup/push-mock.ts --port 5024 &
 *   npx tsx perf/k6/setup/notify-burst.ts --rows 1000 --members 50 --endpoint http://127.0.0.1:5024 --lead 15
 */
import { createECDH, randomBytes } from "node:crypto";
import { signInternal, WEB_TO_WORKER_KID, parseKeyRing } from "../../../packages/contracts/src/internal/auth.ts";
import { KICK_PATH } from "../../../packages/contracts/src/internal/kick.ts";
import { PrismaClient } from "../../../packages/db/src/index.ts";
import { assertFixtureTarget } from "../../../apps/web/scripts/dev/seed-game-fixtures.ts";
import { dispatchJobStatement, insertNotificationsStatement, type NotificationInsert } from "../../../apps/analysis-worker/src/notify/rows.ts";

function arg(name: string, fallback?: string): string {
  const i = process.argv.indexOf(`--${name}`);
  const v = i >= 0 ? process.argv[i + 1] : fallback;
  if (v === undefined) throw new Error(`--${name} is required`);
  return v;
}

const EMAIL = (n: number) => `perf-notify-${n}@perf.replaychess.invalid`;

function checkEndpoint(raw: string): string {
  const u = new URL(raw);
  const loopback = ["127.0.0.1", "localhost", "::1", "[::1]"].includes(u.hostname);
  if (!loopback && u.hostname !== "80.225.200.210") throw new Error(`refusing: ${u.hostname} is not a loopback host or the dev VM (never a real push service)`);
  return raw.replace(/\/+$/, "");
}

async function members(db: PrismaClient, count: number): Promise<{ id: bigint; ref: string }[]> {
  const until = new Date(Date.now() + 30 * 24 * 3600 * 1000);
  const out: { id: bigint; ref: string }[] = [];
  for (let n = 1; n <= count; n++) {
    const u = await db.user.upsert({
      where: { email: EMAIL(n) },
      update: { subscriptionStatus: "active", currentPeriodEnd: until, isActive: true },
      create: {
        email: EMAIL(n),
        name: `Perf Notify ${n}`,
        code: `perfn${String(n).padStart(5, "0")}`,
        googleId: `perf-notify-${n}`,
        onboarded: true,
        plan: "monthly",
        subscriptionStatus: "active",
        currentPeriodEnd: until,
      },
      select: { id: true, referenceId: true },
    });
    out.push({ id: u.id, ref: u.referenceId });
  }
  return out;
}

async function cleanup(db: PrismaClient): Promise<void> {
  const ids = (await db.$queryRaw<{ id: bigint }[]>`SELECT id FROM users WHERE email LIKE 'perf-notify-%@perf.replaychess.invalid'`).map((r) => r.id);
  const n = await db.$executeRaw`DELETE FROM notifications WHERE "userId" = ANY(${ids})`;
  const s = await db.$executeRaw`DELETE FROM push_subscriptions WHERE "userId" = ANY(${ids})`;
  // The members themselves go too (verify-1 tests-quality 2): left behind, 50 synthetic members with an active
  // membership stay in the target database (on a local one they trip the seed guard's 60-user limit for every lease).
  const u = await db.$executeRaw`DELETE FROM users WHERE id = ANY(${ids}) AND email LIKE 'perf-notify-%@perf.replaychess.invalid'`;
  console.log(`[notify-burst] removed ${n} notification(s), ${s} subscription(s) and ${u} perf member(s)`);
}

async function main() {
  if ((process.env.APP_ENV ?? process.env.NEXT_PUBLIC_APP_ENV) === "production") throw new Error("refusing: production");
  const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
  const host = assertFixtureTarget(url);
  const db = new PrismaClient({ datasourceUrl: url });
  try {
    if (process.argv.includes("--cleanup")) return await cleanup(db);
    const rows = Number(arg("rows", "1000"));
    const count = Number(arg("members", "50"));
    const endpoint = checkEndpoint(arg("endpoint", "http://127.0.0.1:5024"));
    const lead = Number(arg("lead", "15"));
    if (!(rows > 0 && rows <= 2000 && count > 0 && count <= rows)) throw new Error("--rows 1..2000 (one drain claims ≤ 2,000) and --members 1..rows");
    console.log(`[notify-burst] database ${host}; ${rows} rows over ${count} members; push service ${endpoint}`);

    const ms = await members(db, count);
    const ids = ms.map((m) => m.id);
    await db.$executeRaw`DELETE FROM push_subscriptions WHERE "userId" = ANY(${ids})`;
    for (const [i, m] of ms.entries()) {
      const ecdh = createECDH("prime256v1");
      ecdh.generateKeys();
      await db.$executeRaw`
        INSERT INTO push_subscriptions ("referenceId", "userId", endpoint, p256dh, auth, platform, "createdAt")
        VALUES (${`cpn${randomBytes(11).toString("hex")}`.slice(0, 25)}, ${m.id}, ${`${endpoint}/push/${i + 1}`},
                ${ecdh.getPublicKey().toString("base64url")}, ${randomBytes(16).toString("base64url")}, 'desktop', now() AT TIME ZONE 'UTC')`;
      await db.$executeRaw`
        INSERT INTO user_settings ("userId", prefs, "updatedAt")
        VALUES (${m.id}, '{"notifications":{"quietHours":{"enabled":false}}}'::jsonb, now() AT TIME ZONE 'UTC')
        ON CONFLICT ("userId") DO UPDATE
          SET prefs = jsonb_set(jsonb_set(user_settings.prefs, '{notifications}', COALESCE(user_settings.prefs -> 'notifications', '{}'::jsonb)),
                                '{notifications,quietHours}', '{"enabled":false}'::jsonb),
              "updatedAt" = now() AT TIME ZONE 'UTC'`;
    }

    const now = Date.now();
    const dueAt = new Date(Math.ceil((now + lead * 1000) / 1000) * 1000);
    const run = randomBytes(4).toString("hex");
    const planned: NotificationInsert[] = Array.from({ length: rows }, (_, k) => ({
      userId: String(ms[k % count]!.id),
      kind: "MISTAKES_DUE",
      dedupeKey: `perf:burst:${run}:${k}`,
      title: "ReplayChess",
      body: `${3 + (k % 9)} mistakes are due. About ${2 + (k % 5)} minutes.`,
      url: "/train",
      data: { due: 3 + (k % 9) },
      runAt: dueAt,
      pushStatus: "PENDING",
      emailStatus: "SKIPPED",
    }));
    let inserted = 0;
    for (let k = 0; k < planned.length; k += 500) {
      const s = insertNotificationsStatement(planned.slice(k, k + 500), now);
      inserted += (await db.$queryRawUnsafe<unknown[]>(s.text, ...s.values)).length;
    }
    const job = dispatchJobStatement(dueAt);
    await db.$queryRawUnsafe(job.text, ...job.values);
    console.log(`[notify-burst] ${inserted} notification(s) due at ${dueAt.toISOString()}; NOTIFY_DUE_AT_MS=${dueAt.getTime()}`);

    const worker = process.env.ANALYSIS_WORKER_URL?.replace(/\/+$/, "");
    if (worker && process.env.INTERNAL_API_SECRET) {
      const body = JSON.stringify({ v: 1, reason: "notify", kinds: ["NOTIFY_DISPATCH", "NOTIFY_REMINDERS"], runAt: dueAt.toISOString() });
      const headers = signInternal({ keys: parseKeyRing(process.env.INTERNAL_API_SECRET), method: "POST", path: KICK_PATH, body, nowMs: Date.now(), kid: WEB_TO_WORKER_KID });
      const res = await fetch(`${worker}${KICK_PATH}`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body });
      console.log(`[notify-burst] worker kick: ${res.status}`);
    } else {
      console.log("[notify-burst] no ANALYSIS_WORKER_URL / INTERNAL_API_SECRET: the worker drains at its next wake");
    }
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
