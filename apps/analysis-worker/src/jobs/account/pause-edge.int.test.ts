// MEMBERSHIP_PAUSE_EDGE and BILLING_CUSTOMER_SYNC (phase-10 plan §7.8, §8.4; P10-WP4) through a booted worker (ENGINE=fake,
// Postgres): the job reads the member's ref (role replay_worker), calls the web's INT-P2 / INT-P3 route signed with
// its OWN key (kid `wk`, body bytes and path in the signature), and ends DONE with the web's answer. The "web" here is a
// local HTTP endpoint that verifies the signature exactly as apps/web/lib/auth/internal-worker.ts does (the web route
// itself is tested in apps/web test/api/subscription-pause.int.test.ts). A 503 from the web is a retryable failure:
// the row goes back to QUEUED with one attempt used.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { ACCOUNT_INTERNAL_PATHS } from "@repo/contracts/internal/account";
import { ReplayGuard, parseKeyRing, restrictKeyRing, signInternal, verifyInternal } from "@repo/contracts/internal/auth";
import { JOB_MAX_ATTEMPTS, JOB_PRIORITY, accountSyncDedupeKey, pauseEdgeDedupeKey } from "@repo/contracts/internal/jobs";
import { bootWorker, type RunningWorker } from "../../boot";
import { loadEnv } from "../../config/env";
import { silentLogger } from "../../obs/log";
import { jobRow, makeUser, setupInt, skipInt, type IntEnv, createdUserIds } from "../../testing/pg";

const k = () => randomBytes(32).toString("base64");

type Received = { path: string; kid: string | null; ok: boolean; body: Record<string, unknown> };

describe("P10-WP4 worker → web calls (Postgres, ENGINE=fake, a verifying web endpoint)", { skip: skipInt }, () => {
  let env: IntEnv;
  let web: Server;
  let webUrl = "";
  let answer = 200;
  const received: Received[] = [];
  const ring = `wk:${k()},webwk:${k()},ws:${k()}`;
  const webwk = parseKeyRing(ring);
  // The web holds the worker's `wk` key and accepts only that kid on these routes.
  const webAccepts = restrictKeyRing(parseKeyRing(ring), ["wk"]);
  const replay = new ReplayGuard();

  before(async () => {
    env = await setupInt("p10pause");
    web = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        const result = verifyInternal({ headers: req.headers, method: req.method ?? "", path: req.url ?? "", body: text, keys: webAccepts, nowMs: Date.now(), replay });
        const body = JSON.parse(text || "{}") as Record<string, unknown>;
        received.push({ path: req.url ?? "", kid: (req.headers["x-rc-kid"] as string | undefined) ?? null, ok: result.ok, body });
        if (!result.ok) {
          res.writeHead(401).end();
          return;
        }
        res.writeHead(answer, { "content-type": "application/json" });
        res.end(answer === 200 ? JSON.stringify({ data: req.url === ACCOUNT_INTERNAL_PATHS.pauseEdge ? { state: "paused" } : { status: "done" } }) : "{}");
      });
    });
    await new Promise<void>((resolve) => web.listen(0, "127.0.0.1", resolve));
    webUrl = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;
  });
  after(async () => {
    await new Promise<void>((resolve) => web.close(() => resolve()));
    await env?.close();
  });

  async function until(check: () => Promise<boolean>, ms = 15_000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await check()) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("timed out");
  }

  async function kick(base: string, kinds: readonly string[]) {
    const body = JSON.stringify({ v: 1, reason: "test", kinds, runAt: new Date().toISOString() });
    const res = await fetch(`${base}/internal/analysis/kick`, {
      method: "POST",
      headers: { ...signInternal({ keys: webwk, kid: "webwk", method: "POST", path: "/internal/analysis/kick", body, nowMs: Date.now() }), "content-type": "application/json" },
      body,
    });
    assert.equal(res.status, 202);
  }

  async function job(kind: "MEMBERSHIP_PAUSE_EDGE" | "BILLING_CUSTOMER_SYNC", userId: string, payload: Record<string, unknown>, dedupeKey: string): Promise<string> {
    const { rows } = await env.owner.query<{ id: string }>(
      `INSERT INTO ${env.schema}.jobs (kind, priority, "dedupeKey", "userId", payload, "runAt", "maxAttempts")
       VALUES ($1::"JobKind", $2, $3, $4::bigint, $5::jsonb, (now() AT TIME ZONE 'UTC') - interval '1 second', $6) RETURNING id::text AS id`,
      [kind, kind === "MEMBERSHIP_PAUSE_EDGE" ? JOB_PRIORITY.PAUSE_EDGE : JOB_PRIORITY.ACCOUNT_SYNC, dedupeKey, userId, JSON.stringify(payload), JOB_MAX_ATTEMPTS[kind]],
    );
    return rows[0]!.id;
  }

  it("signs with `wk`, sends {v, userRef, edge} / {v, userRef}, and ends DONE with the web's answer; a 503 retries", async () => {
    const worker: RunningWorker = await bootWorker(
      loadEnv({
        APP_ENV: "test",
        IMPORT_PAUSED: "on",
        WORKER_DATABASE_URL: env.workerUrl,
        INTERNAL_API_SECRET: ring,
        ENGINE: "fake",
        WORKER_ID: "int-p10pe",
        PORT: "0",
        WEB_APP_URL: webUrl,
        EVAL_CACHE_PATH: join(mkdtempSync(join(tmpdir(), "wk-p10pe-")), "evals.sqlite"),
      }),
      // FIX-1 (verify-1 tests-quality 8): this file's drains take only this file's members' notifications.
      { log: silentLogger, notifyScopeUserIds: createdUserIds },
    );
    try {
      const base = `http://127.0.0.1:${worker.port}`;
      const user = await makeUser(env.owner, "p10pe");
      const today = new Date().toISOString().slice(0, 10);
      const edgeId = await job("MEMBERSHIP_PAUSE_EDGE", user.id, { v: 1, userId: user.id, edge: "start" }, pauseEdgeDedupeKey(user.id, "start", today));
      const syncId = await job("BILLING_CUSTOMER_SYNC", user.id, { v: 1, userId: user.id }, accountSyncDedupeKey(user.id));
      await kick(base, ["MEMBERSHIP_PAUSE_EDGE", "BILLING_CUSTOMER_SYNC"]);
      await until(async () => (await jobRow(env, edgeId)).status === "DONE" && (await jobRow(env, syncId)).status === "DONE");
      const edge = await jobRow(env, edgeId);
      assert.deepEqual(edge.result, { edge: "start", state: "paused" });
      assert.equal(edge.attempts, 1);
      assert.deepEqual((await jobRow(env, syncId)).result, { status: "done" });
      const toEdge = received.find((r) => r.path === ACCOUNT_INTERNAL_PATHS.pauseEdge)!;
      assert.equal(toEdge.kid, "wk");
      assert.equal(toEdge.ok, true, "the web verified the worker's signature");
      assert.deepEqual(toEdge.body, { v: 1, userRef: user.ref, edge: "start" });
      const toSync = received.find((r) => r.path === ACCOUNT_INTERNAL_PATHS.customerSync)!;
      assert.equal(toSync.ok, true);
      assert.deepEqual(toSync.body, { v: 1, userRef: user.ref });

      // The web is down: the job fails retryably (QUEUED again, one attempt used, the reason kept).
      answer = 503;
      const endId = await job("MEMBERSHIP_PAUSE_EDGE", user.id, { v: 1, userId: user.id, edge: "end" }, pauseEdgeDedupeKey(user.id, "end", today));
      await kick(base, ["MEMBERSHIP_PAUSE_EDGE"]);
      await until(async () => {
        const j = await jobRow(env, endId);
        return j.attempts === 1 && j.status === "QUEUED";
      });
      assert.match(String((await jobRow(env, endId)).lastError), /503/);
    } finally {
      await worker.shutdown();
    }
  });
});
