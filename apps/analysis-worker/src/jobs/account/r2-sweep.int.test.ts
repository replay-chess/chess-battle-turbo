// R2_SWEEP and the p10-housekeeping slice against a real Postgres and the local S3 fake (phase-10 plan §7.8, §6.11):
//   - R2_SWEEP: a READY export past `expiresAt` → its archive deleted from the private bucket and the row EXPIRED with
//     `r2Key` cleared; a READY export still valid is untouched; under `avatars/` only objects older than 24 h that no
//     `users."avatarKey"` names are deleted (a referenced one and a fresh upload stay); without R2 the expired rows are
//     still marked and nothing is listed; under `exports/` an archive older than 24 h that no row names (its member
//     deleted mid-build, verify-1 C2) is deleted while a fresh one and a READY row's archive stay;
//   - p10-housekeeping: notifications and username_history older than 90 days and email_budget_days older than 60 go
//     (the first 1,000 in HOUSEKEEPING's batch, the rest by after()'s drain), recent rows stay; the day's R2_SWEEP row is
//     armed once (ON CONFLICT DO NOTHING) when an expired export exists, and the I/O lane is woken.
// Rows are written here as the web's ME-13a / ME-6b / producers leave them. Runs as replay_worker when
// TEST_WORKER_DATABASE_URL is set. Skipped without TEST_DATABASE_URL.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { r2SweepDedupeKey } from "@repo/contracts/internal/jobs";
import { parseAccountSettings, type AccountSettings } from "../../config/env";
import { silentLogger } from "../../obs/log";
import { Metrics } from "../../obs/metrics";
import { realClock } from "../../scheduler/clock";
import { p10Housekeeping, P10_PRUNE_BATCH } from "../../scheduler/recurring/p10-housekeeping";
import type { HousekeepingCtx } from "../../scheduler/recurring/types";
import { RecordingEmitter } from "../../socket/emit";
import { jobContext, jobOutcome, setupP10Int } from "../../testing/p10";
import { makeUser, run, skipInt, type IntEnv, type TestUser } from "../../testing/pg";
import { startS3Fake, type S3Fake } from "../../testing/s3-fake";
import { r2SweepHandler } from "./r2-sweep";

const DAY_MS = 86_400_000;

describe("R2_SWEEP and p10-housekeeping (Postgres + S3 fake)", { skip: skipInt }, () => {
  let env: IntEnv;
  let s3: S3Fake;
  let settings: AccountSettings;
  let user: TestUser;
  let seq = 0;
  const q = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => (await env.owner.query<T>(sql, params)).rows;
  const ref = (p: string) => `${p}${run}${String(++seq).padStart(3, "0")}`.padEnd(25, "0").slice(0, 25);

  before(async () => {
    env = await setupP10Int("p10sweep");
    s3 = await startS3Fake();
    settings = parseAccountSettings(
      {
        R2_ACCOUNT_ID: "fakeaccount",
        R2_ACCESS_KEY_ID: s3.accessKeyId,
        R2_SECRET_ACCESS_KEY: s3.secretAccessKey,
        R2_BUCKET: "media",
        R2_PRIVATE_BUCKET: "private",
        R2_ENDPOINT: s3.url,
      },
      "test",
    );
    user = await makeUser(env.owner, "p10sweep");
  });
  after(async () => {
    await s3?.close();
    await env?.close();
  });

  async function readyExport(expiresInMs: number): Promise<{ ref: string; key: string }> {
    const r = ref("cx");
    const key = `exports/${user.ref}/${r}.zip`;
    await env.owner.query(
      `INSERT INTO data_export_jobs ("referenceId", "userId", status, "requestedAt", "readyAt", "expiresAt", "r2Key", bytes)
       VALUES ($1, $2, 'READY', now() - interval '8 days', now() - interval '7 days', (now() AT TIME ZONE 'UTC') + ($3::int * interval '1 millisecond'), $4, 3)`,
      [r, user.id, expiresInMs, key],
    );
    s3.objects.set(`private/${key}`, { body: Buffer.from("zip"), contentType: "application/zip", lastModified: new Date(Date.now() - 7 * DAY_MS) });
    return { ref: r, key };
  }
  const exportState = async (r: string) =>
    (await q<{ status: string; r2Key: string | null }>(`SELECT status::text AS status, "r2Key" FROM data_export_jobs WHERE "referenceId" = $1`, [r]))[0]!;

  it("expires past-due exports and deletes only old unreferenced avatars", async () => {
    const expired = await readyExport(-60_000);
    const valid = await readyExport(3 * DAY_MS);
    const referenced = `avatars/${user.ref}/ref.webp`;
    const orphan = `avatars/${user.ref}/old.webp`;
    const fresh = `avatars/${user.ref}/new.webp`;
    for (const [k, ageMs] of [[referenced, 3 * DAY_MS], [orphan, 2 * DAY_MS], [fresh, 3_600_000]] as const) {
      s3.objects.set(`media/${k}`, { body: Buffer.from("img"), contentType: "image/webp", lastModified: new Date(Date.now() - ageMs) });
    }
    await env.owner.query(`UPDATE users SET "avatarKey" = $2 WHERE id = $1`, [user.id, referenced]);

    const { ctx, jobId } = await jobContext(env, "R2_SWEEP", { v: 1, day: new Date().toISOString().slice(0, 10) }, { clock: realClock(), emitter: new RecordingEmitter() });
    assert.equal(await r2SweepHandler({ settings }).run(ctx), "done");
    const job = await jobOutcome(env, jobId);
    assert.equal(job.status, "DONE");
    assert.ok((job.result as { expired: number }).expired >= 1);
    assert.equal((job.result as { orphansDeleted: number }).orphansDeleted, 1);

    assert.deepEqual(await exportState(expired.ref), { status: "EXPIRED", r2Key: null });
    assert.equal(s3.objects.has(`private/${expired.key}`), false);
    assert.deepEqual(await exportState(valid.ref), { status: "READY", r2Key: valid.key });
    assert.equal(s3.objects.has(`private/${valid.key}`), true);
    assert.deepEqual(s3.keys("media", `avatars/${user.ref}/`), [fresh, referenced].sort());
  });

  it("deletes old export archives that no row names (a member deleted mid-build); fresh ones and READY ones stay", async () => {
    const valid = await readyExport(3 * DAY_MS);
    const gone = `exports/cgonemember${run}`.slice(0, 33) + "/cxorphan.zip";
    const young = `exports/cgonemember${run}`.slice(0, 33) + "/cxyoung.zip";
    s3.objects.set(`private/${gone}`, { body: Buffer.from("zip"), contentType: "application/zip", lastModified: new Date(Date.now() - 2 * DAY_MS) });
    s3.objects.set(`private/${young}`, { body: Buffer.from("zip"), contentType: "application/zip", lastModified: new Date(Date.now() - 3_600_000) });
    const { ctx, jobId } = await jobContext(env, "R2_SWEEP", { v: 1, day: new Date().toISOString().slice(0, 10) }, { clock: realClock(), emitter: new RecordingEmitter() });
    assert.equal(await r2SweepHandler({ settings }).run(ctx), "done");
    assert.equal(((await jobOutcome(env, jobId)).result as { orphanExportsDeleted: number }).orphanExportsDeleted, 1);
    assert.equal(s3.objects.has(`private/${gone}`), false);
    assert.equal(s3.objects.has(`private/${young}`), true);
    assert.equal(s3.objects.has(`private/${valid.key}`), true);
  });

  it("without R2 the expired rows are still marked and nothing is listed", async () => {
    const expired = await readyExport(-1_000);
    const before = s3.log.length;
    const { ctx, jobId } = await jobContext(env, "R2_SWEEP", { v: 1, day: new Date().toISOString().slice(0, 10) }, { clock: realClock(), emitter: new RecordingEmitter() });
    await r2SweepHandler({ settings: { ...settings, r2: null } }).run(ctx);
    assert.equal((await exportState(expired.ref)).status, "EXPIRED");
    assert.equal(s3.log.length, before);
    assert.equal(((await jobOutcome(env, jobId)).result as { r2: string }).r2, "off");
  });

  it("prunes old notifications, username history and budget days (draining a backlog) and arms the day's sweep once", async () => {
    const old = 91;
    await env.owner.query(
      `INSERT INTO notifications ("referenceId", "userId", kind, "dedupeKey", title, body, "createdAt")
       SELECT 'cn' || $2 || lpad(i::text, 5, '0') || 'z000000', $1, 'TEST', 'hk:' || $2 || ':' || i, 't', 'b',
              (now() AT TIME ZONE 'UTC') - (CASE WHEN i <= $3 THEN $4 ELSE 10 END || ' days')::interval
         FROM generate_series(1, $3 + 3) AS i`,
      [user.id, run.slice(0, 12), P10_PRUNE_BATCH + 5, old],
    );
    await env.owner.query(
      `INSERT INTO username_history ("oldKey", "oldName", "userId", "changedAt") VALUES
         ($1, $1, $3, (now() AT TIME ZONE 'UTC') - interval '91 days'), ($2, $2, $3, (now() AT TIME ZONE 'UTC') - interval '5 days')`,
      [`hko_${run}`.slice(0, 20), `hkn_${run}`.slice(0, 20), user.id],
    );
    await env.owner.query(
      `INSERT INTO ${env.schema}.email_budget_days (day, total) VALUES ((now() AT TIME ZONE 'UTC')::date - 61, 3), ((now() AT TIME ZONE 'UTC')::date - 2, 4)`,
    );
    await readyExport(-1_000);

    let woken = 0;
    const now = new Date();
    const ctx: HousekeepingCtx = {
      db: env.db,
      clock: realClock(),
      log: silentLogger,
      metrics: new Metrics({ workerId: "int-p10sweep", bootId: "00000001", version: "0", profile: "sf18-v1" }, now.getTime()),
      signal: new AbortController().signal,
      now,
      evalCache: null,
      evalCacheMaxBytes: 0,
      wakeIo: () => void woken++,
    };
    const rows = await env.db.batch(p10Housekeeping.statements!(ctx));
    assert.equal(rows[0]![0]!.deleted, P10_PRUNE_BATCH, "the first batch is capped");
    await p10Housekeeping.after!(ctx, rows);

    const [n] = await q<{ old: number; recent: number }>(
      `SELECT count(*) FILTER (WHERE "createdAt" < now() - interval '90 days')::int AS old, count(*) FILTER (WHERE "createdAt" >= now() - interval '90 days')::int AS recent
         FROM notifications WHERE "userId" = $1`,
      [user.id],
    );
    assert.deepEqual(n, { old: 0, recent: 3 });
    assert.deepEqual(
      (await q<{ oldKey: string }>(`SELECT "oldKey" FROM username_history WHERE "userId" = $1`, [user.id])).map((r) => r.oldKey),
      [`hkn_${run}`.slice(0, 20)],
    );
    assert.deepEqual((await q<{ total: number }>(`SELECT total FROM ${env.schema}.email_budget_days`)).map((r) => r.total), [4]);

    const day = now.toISOString().slice(0, 10);
    const sweeps = await q<{ priority: number; payload: unknown; status: string }>(
      `SELECT priority, payload, status::text AS status FROM ${env.schema}.jobs WHERE "dedupeKey" = $1`,
      [r2SweepDedupeKey(day)],
    );
    assert.deepEqual(sweeps, [{ priority: 0, payload: { v: 1, day }, status: "QUEUED" }]);
    assert.equal(woken, 1);
    // A second HOUSEKEEPING the same day arms nothing new.
    const again = await env.db.batch(p10Housekeeping.statements!(ctx));
    assert.equal(again[3]![0]!.armed, 0);
    assert.equal((await q(`SELECT 1 FROM ${env.schema}.jobs WHERE "dedupeKey" = $1`, [r2SweepDedupeKey(day)])).length, 1);
  });
});
