// ACCOUNT_PURGE against a real Postgres and local fakes of every outside party (phase-10 plan §8.12 step machine,
// §12.4 `account-purge.test.ts`; build plan WP5 acceptance "purge steps run through fakes: the provider seam, a Clerk
// fake (never a real Clerk delete), the S3 fake, a PostHog fake, and the dry-run email"):
//   - the web (INT-P1) is a loopback server that verifies the worker's `wk` signature exactly as the web route does
//     (@repo/contracts/internal/auth verifyInternal over METHOD, path and body) and, like the real route, writes the
//     step's own state and nulls the provider id / Clerk id before it answers {status}; it never calls Clerk or the
//     payment provider (those seams are the web's, tested there);
//   - R2 is testing/s3-fake.ts (the member's avatar and export objects; another member's avatar must survive);
//   - PostHog is a loopback server answering the persons lookup and delete (bearer key checked);
//   - email is the dry-run transport (records the rendered message, never sends).
// Cases: everything settles in one run (secrets nulled, completedAt set, PostHog asked with the OLD ref, web steps
// counted once); a partial failure retries only the failed steps on a future-dated row; a step that exhausts its 10
// attempts is `failed` and fires the fatal hook once (default: a Sentry exception tagged severity=fatal, deletion id
// only); `clerk` deletions skip clerk_delete; an unknown deletion is skipped; no R2 / no PostHog key / no address →
// skipped steps. The deletion rows are written here as the web's deletion transaction writes them (initialPurgeSteps,
// sealText with ACCOUNT_DATA_KEYS). Runs as replay_worker when TEST_WORKER_DATABASE_URL is set. Skipped without
// TEST_DATABASE_URL.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { parseKeyRing, verifyInternal } from "@repo/contracts/internal/auth";
import { initialPurgeSteps, PURGE_MAX_ATTEMPTS, type PurgeSteps } from "@repo/domain/account/deletion-plan";
import { sealText } from "@repo/domain/account/seal";
import { parseAccountSettings, type AccountSettings } from "../../config/env";
import { DryRunTransport } from "../../notify/transport";
import { realClock } from "../../scheduler/clock";
import { RecordingEmitter } from "../../socket/emit";
import { jobContext, jobOutcome, setupP10Int } from "../../testing/p10";
import { run, skipInt, type IntEnv } from "../../testing/pg";
import { startS3Fake, type S3Fake } from "../../testing/s3-fake";
import { accountPurgeHandler, type AccountPurgeOptions, type PurgeFatal } from "./account-purge";
import type { AccountDeps } from "./deps";

const key32 = () => randomBytes(32).toString("base64");

interface Listening {
  url: string;
  close(): Promise<void>;
}

async function listen(handler: Parameters<typeof createServer>[1]): Promise<Listening & { server: Server }> {
  const server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    server,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

const readAll = (req: import("node:http").IncomingMessage) =>
  new Promise<string>((resolve) => {
    let s = "";
    req.on("data", (c: Buffer) => (s += c.toString("utf8")));
    req.on("end", () => resolve(s));
  });

describe("ACCOUNT_PURGE (Postgres + web, S3, PostHog fakes + dry-run email)", { skip: skipInt }, () => {
  let env: IntEnv;
  let s3: S3Fake;
  let web: Listening;
  let posthog: Listening;
  let settings: AccountSettings;
  const ring = `wk:${key32()}`;
  const keys = parseKeyRing(ring);
  const dataKey = { kid: "k1", key: randomBytes(32) };
  const posthogKey = `phx_${randomBytes(12).toString("hex")}`;
  let seq = 0;

  /** INT-P1 as the web answers it; `fail[step]` = how many next calls answer 503. */
  const webCalls: { deletionId: string; step: string; verified: boolean }[] = [];
  const webFail: Record<string, number> = {};
  /** `billing_cancel` answers as the web does for a retired provider's subscription (H1): recorded, not cancelled. */
  let webRetired = false;
  /** PostHog: what it saw and the next failures. */
  const posthogCalls: { method: string; path: string; distinctId: string | null; auth: boolean }[] = [];
  let posthogFail = 0;

  const q = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => (await env.owner.query<T>(sql, params)).rows;

  before(async () => {
    env = await setupP10Int("p10purge");
    s3 = await startS3Fake();
    web = await listen(async (req, res) => {
      const body = await readAll(req);
      const url = new URL(req.url ?? "/", "http://web");
      const m = /^\/api\/internal\/account-purge\/([a-z0-9]+)\/(billing_cancel|billing_customer_delete|clerk_delete)$/.exec(url.pathname);
      const verified = verifyInternal({ headers: req.headers as Record<string, string>, method: req.method ?? "", path: url.pathname, body, keys, nowMs: Date.now() }).ok;
      if (!m || req.method !== "POST") return void res.writeHead(404).end();
      webCalls.push({ deletionId: m[1]!, step: m[2]!, verified });
      if (!verified || body !== JSON.stringify({ v: 1 })) return void res.writeHead(401).end();
      if ((webFail[m[2]!] ?? 0) > 0) {
        webFail[m[2]!]!--;
        res.writeHead(503, { "content-type": "application/json" });
        return void res.end(JSON.stringify({ error: { code: "upstream_unavailable" } }));
      }
      if (webRetired && m[2] === "billing_cancel") {
        await env.owner.query(
          `UPDATE account_deletions SET steps = jsonb_set(steps, '{billing_cancel}', jsonb_build_object('status', 'retired_provider',
                  'attempts', COALESCE((steps -> 'billing_cancel' ->> 'attempts')::int, 0) + 1, 'lastError', 'retired_provider', 'doneAt', NULL))
            WHERE id = $1`,
          [m[1]],
        );
        res.writeHead(200, { "content-type": "application/json" });
        return void res.end(JSON.stringify({ data: { status: "retired_provider" } }));
      }
      const column = m[2] === "clerk_delete" ? `"clerkUserId"` : m[2] === "billing_customer_delete" ? `"billingCustomerId"` : `"billingSubscriptionId"`;
      await env.owner.query(
        `UPDATE account_deletions
            SET steps = jsonb_set(steps, ARRAY[$2::text], jsonb_build_object('status', 'done',
                  'attempts', COALESCE((steps -> $2::text ->> 'attempts')::int, 0) + 1, 'lastError', NULL,
                  'doneAt', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))),
                ${column} = NULL
          WHERE id = $1`,
        [m[1], m[2]],
      );
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: { status: "done" } }));
    });
    posthog = await listen(async (req, res) => {
      await readAll(req);
      const url = new URL(req.url ?? "/", "http://ph");
      const auth = req.headers.authorization === `Bearer ${posthogKey}`;
      posthogCalls.push({ method: req.method ?? "", path: url.pathname, distinctId: url.searchParams.get("distinct_id"), auth });
      if (!auth) return void res.writeHead(401).end();
      if (posthogFail > 0) {
        posthogFail--;
        return void res.writeHead(500).end();
      }
      if (req.method === "GET" && url.pathname === "/api/projects/4242/persons/") {
        res.writeHead(200, { "content-type": "application/json" });
        return void res.end(JSON.stringify({ results: [{ uuid: "0190-person-uuid", distinct_ids: [url.searchParams.get("distinct_id")] }] }));
      }
      if (req.method === "DELETE" && url.pathname === "/api/projects/4242/persons/0190-person-uuid/") return void res.writeHead(204).end();
      res.writeHead(404).end();
    });
    settings = parseAccountSettings(
      {
        R2_ACCOUNT_ID: "fakeaccount",
        R2_ACCESS_KEY_ID: s3.accessKeyId,
        R2_SECRET_ACCESS_KEY: s3.secretAccessKey,
        R2_BUCKET: "media",
        R2_PRIVATE_BUCKET: "private",
        R2_ENDPOINT: s3.url,
        WEB_APP_URL: web.url,
        POSTHOG_PERSONAL_API_KEY: posthogKey,
        POSTHOG_PROJECT_ID: "4242",
        ACCOUNT_DATA_KEYS: `${dataKey.kid}:${dataKey.key.toString("base64")}`,
        EMAIL_TRANSPORT: "dry-run",
        EMAIL_FROM: "ReplayChess <hello@playchess.tech>",
      },
      "test",
    );
  });

  after(async () => {
    await web?.close();
    await posthog?.close();
    await s3?.close();
    await env?.close();
  });

  interface Deletion {
    id: string;
    ref: string;
    email: string;
  }

  /** The row the web's deletion transaction writes (account-deletion service, phase b). */
  async function makeDeletion(o: { source?: "user" | "clerk"; subscription?: boolean; customer?: boolean; email?: boolean; steps?: Partial<PurgeSteps> } = {}): Promise<Deletion> {
    seq++;
    const id = `cd${run}${String(seq).padStart(3, "0")}`.padEnd(25, "0").slice(0, 25);
    const ref = `cu${run}${String(seq).padStart(3, "0")}`.padEnd(25, "0").slice(0, 25);
    const email = `deleted-${run}-${seq}@test.invalid`;
    const source = o.source ?? "user";
    const steps = {
      ...initialPurgeSteps({ source, subscriptionId: o.subscription === false ? null : "sub_x", subscriptionStatus: "active", hasBillingCustomer: o.customer !== false, hasLichessToken: false, hasEmail: o.email !== false }),
      ...o.steps,
    };
    await env.owner.query(
      `INSERT INTO account_deletions (id, "userRefHash", "emailHash", "clerkUserId", "billingCustomerId", "billingSubscriptionId", "emailEnc",
                                      "r2Prefixes", "posthogDistinctId", source, steps)
       VALUES ($1, repeat('a', 64), repeat('b', 64), $2, $9, $3, $4, $5, $6, $7, $8::jsonb)`,
      [
        id,
        source === "clerk" ? null : `user_${run}${seq}`,
        o.subscription === false ? null : "sub_x",
        o.email === false ? null : sealText(email, [dataKey]),
        [`avatars/${ref}/`, `exports/${ref}/`],
        ref,
        source,
        JSON.stringify(steps),
        o.customer === false ? null : "cus_x",
      ],
    );
    s3.objects.set(`media/avatars/${ref}/a.webp`, { body: Buffer.from("img"), contentType: "image/webp", lastModified: new Date() });
    s3.objects.set(`private/exports/${ref}/x.zip`, { body: Buffer.from("zip"), contentType: "application/zip", lastModified: new Date() });
    return { id, ref, email };
  }

  async function runPurge(d: { id: string }, opts: AccountPurgeOptions & { settingsOverride?: AccountSettings } = {}) {
    const { ctx, jobId, telemetry } = await jobContext(env, "ACCOUNT_PURGE", { v: 1, deletionId: d.id }, { clock: realClock(), emitter: new RecordingEmitter() });
    const transport = opts.transport ?? new DryRunTransport();
    const deps: AccountDeps = { settings: opts.settingsOverride ?? settings, keys };
    const outcome = await accountPurgeHandler(deps, { posthogHost: posthog.url, ...opts, transport }).run(ctx);
    return { outcome, jobId, telemetry, transport: transport as DryRunTransport };
  }

  const deletionRow = async (id: string) =>
    (
      await q<{ steps: PurgeSteps; clerkUserId: string | null; billingSubscriptionId: string | null; emailEnc: Buffer | null; posthogDistinctId: string | null; completed: boolean; lastError: string | null }>(
        `SELECT steps, "clerkUserId", "billingSubscriptionId", "emailEnc", "posthogDistinctId", ("completedAt" IS NOT NULL) AS completed, "lastError"
           FROM account_deletions WHERE id = $1`,
        [id],
      )
    )[0]!;
  const statuses = (steps: PurgeSteps) => Object.fromEntries(Object.entries(steps).map(([k, v]) => [k, v.status]));

  it("settles every step in one run through the fakes: secrets nulled, completedAt set, the old ref sent to PostHog", async () => {
    const other = `avatars/cother${run}`.padEnd(30, "0") + "/keep.webp";
    s3.objects.set(`media/${other}`, { body: Buffer.from("k"), contentType: "image/webp", lastModified: new Date() });
    const d = await makeDeletion();
    webCalls.length = 0;
    posthogCalls.length = 0;
    const { outcome, jobId, transport } = await runPurge(d);
    assert.equal(outcome, "done");
    const row = await deletionRow(d.id);
    assert.deepEqual(statuses(row.steps), {
      billing_cancel: "done",
      billing_customer_delete: "done",
      clerk_delete: "done",
      lichess_revoke: "skipped",
      r2_delete: "done",
      posthog_delete: "done",
      confirmation_email: "done",
    });
    assert.equal(row.steps.billing_cancel.attempts, 1, "the web wrote its step once; the worker did not count it again");
    assert.equal(row.steps.clerk_delete.attempts, 1);
    assert.equal(row.completed, true);
    assert.deepEqual([row.clerkUserId, row.billingSubscriptionId, row.emailEnc, row.posthogDistinctId], [null, null, null, null]);
    const job = await jobOutcome(env, jobId);
    assert.equal(job.status, "DONE");
    assert.equal((job.result as { complete: boolean }).complete, true);

    assert.deepEqual(webCalls.map((c) => [c.step, c.verified]), [["billing_cancel", true], ["billing_customer_delete", true], ["clerk_delete", true]]);
    assert.deepEqual(s3.keys("media", `avatars/${d.ref}/`), []);
    assert.deepEqual(s3.keys("private", `exports/${d.ref}/`), []);
    assert.ok(s3.objects.has(`media/${other}`), "another member's avatar survives");
    assert.deepEqual(
      posthogCalls.map((c) => [c.method, c.distinctId, c.auth]),
      [["GET", d.ref, true], ["DELETE", null, true]],
    );
    assert.equal(transport.sent.length, 1);
    assert.equal(transport.sent[0]!.to, `de***@test.invalid`);
    assert.match(transport.sent[0]!.subject, /deleted/i);

    // A second run of a completed deletion does nothing.
    webCalls.length = 0;
    const again = await runPurge(d);
    assert.deepEqual((await jobOutcome(env, again.jobId)).result, { skipped: "already_complete" });
    assert.equal(webCalls.length, 0);
  });

  it("a partial failure reschedules the row and the next run retries only the failed steps", async () => {
    const d = await makeDeletion();
    webCalls.length = 0;
    posthogCalls.length = 0;
    webFail.clerk_delete = 1;
    posthogFail = 1;
    const first = await runPurge(d);
    let row = await deletionRow(d.id);
    assert.deepEqual(statuses(row.steps), {
      billing_cancel: "done",
      billing_customer_delete: "done",
      clerk_delete: "pending",
      lichess_revoke: "skipped",
      r2_delete: "done",
      posthog_delete: "pending",
      confirmation_email: "done",
    });
    assert.equal(row.steps.clerk_delete.attempts, 1);
    assert.match(row.steps.clerk_delete.lastError ?? "", /503/);
    assert.match(row.lastError ?? "", /^(clerk_delete|posthog_delete): /);
    assert.equal(row.completed, false);
    assert.notEqual(row.clerkUserId, null, "the Clerk id stays until its step is done");
    assert.notEqual(row.posthogDistinctId, null);
    const [job] = await q<{ status: string; attempts: number; inSec: number }>(
      `SELECT status::text AS status, attempts, extract(epoch FROM ("runAt" - (now() AT TIME ZONE 'UTC')))::float8 AS "inSec"
         FROM ${env.schema}.jobs WHERE id = $1`,
      [first.jobId],
    );
    assert.equal(job!.status, "QUEUED", "a future-dated row, not a sleep");
    assert.equal(job!.attempts, 0);
    assert.ok(job!.inSec > 50 && job!.inSec <= 61, `retry in ${job!.inSec} s (the first back-off is 1 min)`);

    webCalls.length = 0;
    const s3Before = s3.log.length;
    const second = await runPurge(d, { transport: first.transport });
    row = await deletionRow(d.id);
    assert.equal(row.completed, true);
    assert.deepEqual(webCalls.map((c) => c.step), ["clerk_delete"], "billing_cancel is not called again");
    assert.equal(s3.log.length, s3Before, "r2_delete is not run again");
    assert.equal(second.transport.sent.length, 1, "the confirmation is not sent twice");
    assert.equal(row.steps.posthog_delete.attempts, 2);
    assert.equal(row.steps.clerk_delete.attempts, 2);
  });

  it("a step that fails its 10th attempt is failed for good and fires the fatal hook once", async () => {
    const d = await makeDeletion({ steps: { billing_cancel: { status: "pending", attempts: PURGE_MAX_ATTEMPTS - 1, lastError: "earlier", doneAt: null } } });
    webFail.billing_cancel = 100;
    const fatals: PurgeFatal[] = [];
    try {
      const { jobId } = await runPurge(d, { onFatal: (f) => fatals.push(f) });
      const row = await deletionRow(d.id);
      assert.equal(row.steps.billing_cancel.status, "failed");
      assert.equal(row.steps.billing_cancel.attempts, PURGE_MAX_ATTEMPTS);
      assert.deepEqual(fatals, [{ deletionId: d.id, step: "billing_cancel", attempts: PURGE_MAX_ATTEMPTS }]);
      assert.equal(row.completed, false, "a failed step never completes the deletion");
      assert.equal(row.steps.clerk_delete.status, "done", "the other steps still ran");
      const job = await jobOutcome(env, jobId);
      assert.equal(job.status, "DONE");
      assert.deepEqual((job.result as { fatal: string[] }).fatal, ["billing_cancel"]);

      // Default hook: a Sentry exception tagged severity=fatal with the deletion id and no PII.
      const d2 = await makeDeletion({ steps: { billing_cancel: { status: "pending", attempts: PURGE_MAX_ATTEMPTS - 1, lastError: null, doneAt: null } } });
      const { telemetry } = await runPurge(d2);
      assert.equal(telemetry.exceptions.length, 1);
      assert.equal(telemetry.exceptions[0]!.context.severity, "fatal");
      assert.equal(telemetry.exceptions[0]!.context.deletionId, d2.id);
      assert.ok(!String((telemetry.exceptions[0]!.error as Error).message).includes(d2.email));
    } finally {
      webFail.billing_cancel = 0;
    }
  });

  it("security review H1: a retired provider's subscription is read back as retired_provider: not done, no fatal, the deletion stays open, never retried", async () => {
    const d = await makeDeletion();
    webCalls.length = 0;
    webRetired = true;
    try {
      const { jobId, telemetry } = await runPurge(d);
      let row = await deletionRow(d.id);
      assert.equal(row.steps.billing_cancel.status, "retired_provider");
      assert.equal(row.steps.billing_cancel.attempts, 1, "the web's own write, not counted again");
      assert.equal(row.billingSubscriptionId, "sub_x", "the id stays for the owner");
      assert.equal(row.completed, false);
      assert.equal(telemetry.exceptions.length, 0, "the web raised the alert; no fatal from the worker");
      assert.equal((await jobOutcome(env, jobId)).status, "DONE");
      webCalls.length = 0;
      await runPurge(d);
      row = await deletionRow(d.id);
      assert.equal(row.steps.billing_cancel.status, "retired_provider");
      assert.ok(!webCalls.some((c) => c.step === "billing_cancel"), "never sent again");
    } finally {
      webRetired = false;
    }
  });

  it("clerk deletions skip clerk_delete; no R2, no PostHog key and no address skip their steps; an unknown deletion is skipped", async () => {
    const d = await makeDeletion({ source: "clerk", subscription: false, customer: false, email: false });
    webCalls.length = 0;
    const bare = parseAccountSettings({ WEB_APP_URL: web.url }, "test");
    const { jobId } = await runPurge(d, { settingsOverride: bare });
    const row = await deletionRow(d.id);
    assert.deepEqual(statuses(row.steps), {
      billing_cancel: "skipped",
      billing_customer_delete: "skipped",
      clerk_delete: "skipped",
      lichess_revoke: "skipped",
      r2_delete: "skipped",
      posthog_delete: "skipped",
      confirmation_email: "skipped",
    });
    assert.equal(webCalls.length, 0, "no web step to run");
    assert.equal(row.completed, true);
    assert.equal(row.posthogDistinctId, null);
    assert.equal((await jobOutcome(env, jobId)).status, "DONE");

    const missing = await runPurge({ id: `cdmissing${run}`.padEnd(25, "0").slice(0, 25) });
    assert.deepEqual((await jobOutcome(env, missing.jobId)).result, { skipped: "no_deletion" });
  });

  it("a sealed address the keys cannot open is a retried failure, never a silent skip", async () => {
    const d = await makeDeletion();
    const otherKeys = parseAccountSettings({ ...rawOf(web.url, posthogKey, s3), ACCOUNT_DATA_KEYS: `k2:${key32()}` }, "test");
    await runPurge(d, { settingsOverride: otherKeys });
    const row = await deletionRow(d.id);
    assert.equal(row.steps.confirmation_email.status, "pending");
    assert.match(row.steps.confirmation_email.lastError ?? "", /unknown kid/);
    assert.notEqual(row.emailEnc, null, "the sealed address is kept for the retry");
  });
});

/** The raw env of the suite's settings (to vary one variable). */
function rawOf(webUrl: string, posthogKey: string, s3: S3Fake): Record<string, string> {
  return {
    R2_ACCOUNT_ID: "fakeaccount",
    R2_ACCESS_KEY_ID: s3.accessKeyId,
    R2_SECRET_ACCESS_KEY: s3.secretAccessKey,
    R2_BUCKET: "media",
    R2_PRIVATE_BUCKET: "private",
    R2_ENDPOINT: s3.url,
    WEB_APP_URL: webUrl,
    POSTHOG_PERSONAL_API_KEY: posthogKey,
    POSTHOG_PROJECT_ID: "4242",
    EMAIL_TRANSPORT: "dry-run",
  };
}
