/**
 * open.ts --apply on a real Postgres and a loopback PostHog stand-in (phase-13 plan §7.12, window step 17): the
 * `launch.opened` row lands in `audit_logs` through lib/audit.ts (category SYSTEM, actor SYSTEM, target launch/<variant>,
 * meta without PII), the annotation is one POST with the key in the Authorization header, and the owner's "skip" leaves
 * a step out. Runs inside a transaction that is rolled back (the shared database keeps nothing). The notice step is
 * skipped here (`--skip-notice`): its live form needs Edge Config and the production socket (stage B); its dry form runs
 * in open.test.ts. Skipped unless TEST_DATABASE_URL is set (loopback hosts only).
 */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import type { PrismaClient } from "@repo/db";
import type { AuditDb } from "../../lib/audit";
import { assertNotLive } from "./lib/rehearsal-target";
import { main, type Io } from "./open";

const URL_ = process.env.TEST_DATABASE_URL;
const skip = !URL_ ? "TEST_DATABASE_URL not set" : false;

let prisma: PrismaClient;
let server: Server;
let posthog = "";
const posts: { path: string; auth: string; body: unknown }[] = [];

class Rollback extends Error {}

async function inRollback(fn: (tx: AuditDb & { $queryRawUnsafe<T>(sql: string, ...v: unknown[]): Promise<T> }) => Promise<void>): Promise<void> {
  try {
    await prisma.$transaction(
      async (tx) => {
        await fn(tx as never);
        throw new Rollback();
      },
      { timeout: 60_000 },
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}

before(async () => {
  if (skip) return;
  const host = new URL(URL_!).hostname;
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) throw new Error(`refusing to run against ${host}: use the local Postgres`);
  const { createPrismaClient } = await import("@repo/db");
  prisma = createPrismaClient({ datasourceUrl: URL_! });
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      posts.push({ path: req.url ?? "", auth: req.headers.authorization ?? "", body: raw ? JSON.parse(raw) : null });
      res.writeHead(201, { "content-type": "application/json" }).end(JSON.stringify({ id: posts.length }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  posthog = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  if (skip) return;
  await prisma.$disconnect();
  await new Promise<void>((r) => server.close(() => r()));
});

const sink = (answers: string[] = []) => {
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = { out: (l) => out.push(l), err: (l) => err.push(l), ask: async () => answers.shift() ?? "" };
  return { io, out, err };
};

describe("open --apply", { skip }, () => {
  it("writes audit_logs launch.opened and posts one annotation (key in the header only)", async () => {
    posts.length = 0;
    await inRollback(async (tx) => {
      const before = new Date(Date.now() - 1000);
      const { io, out, err } = sink(["audit", "annotate"]);
      const env = { POSTHOG_API_HOST: posthog, POSTHOG_PERSONAL_API_KEY: "phx_test_key", POSTHOG_PROJECT_ID: "4242" };
      const code = await main(["--apply", "--skip-notice"], { env, io, variant: "early", openDb: async () => ({ db: tx, close: async () => {} }) });
      assert.equal(code, 0, `${out.join("\n")}\n${err.join("\n")}`);
      const rows = await tx.$queryRawUnsafe<{ category: string; action: string; actorKind: string; targetType: string; targetId: string; meta: Record<string, unknown> }[]>(
        `SELECT category::text AS category, action, "actorKind"::text AS "actorKind", "targetType", "targetId", meta FROM audit_logs WHERE action = 'launch.opened' AND at >= $1::timestamp ORDER BY id DESC LIMIT 1`,
        before.toISOString().replace("Z", ""),
      );
      assert.equal(rows.length, 1);
      assert.deepEqual({ ...rows[0] }, { category: "SYSTEM", action: "launch.opened", actorKind: "SYSTEM", targetType: "launch", targetId: "early", meta: { variant: "early", target: "production" } });
      assert.equal(posts.length, 1);
      assert.equal(posts[0]!.path, "/api/projects/4242/annotations/");
      assert.equal(posts[0]!.auth, "Bearer phx_test_key");
      assert.equal((posts[0]!.body as { content: string }).content, "Launch opened (early)");
      assert.ok(!out.join("\n").includes("phx_test_key"));
    });
  });

  it("the capacity tools refuse the database once open.ts wrote its row (one marker for writer and guard; verify-1 re-run tests N2)", async () => {
    posts.length = 0;
    await inRollback(async (tx) => {
      // A clean start inside the rolled-back transaction: no opened row, so a rehearsal target is accepted.
      await tx.$queryRawUnsafe(`DELETE FROM audit_logs WHERE action = 'launch.opened'`);
      await assertNotLive(tx);
      const { io, out, err } = sink(["audit", "skip"]);
      const env = { POSTHOG_API_HOST: posthog, POSTHOG_PERSONAL_API_KEY: "k", POSTHOG_PROJECT_ID: "1" };
      const code = await main(["--apply", "--skip-notice"], { env, io, variant: "early", openDb: async () => ({ db: tx, close: async () => {} }) });
      assert.equal(code, 0, `${out.join("\n")}\n${err.join("\n")}`);
      await assert.rejects(assertNotLive(tx), /this database has opened/);
    });
  });

  it("the owner's skip leaves a step out", async () => {
    posts.length = 0;
    await inRollback(async (tx) => {
      const { io, out } = sink(["skip", "annotate"]);
      const env = { POSTHOG_API_HOST: posthog, POSTHOG_PERSONAL_API_KEY: "k", POSTHOG_PROJECT_ID: "1" };
      const code = await main(["--apply", "--skip-notice"], { env, io, variant: "early", openDb: async () => ({ db: tx, close: async () => {} }) });
      assert.equal(code, 0, out.join("\n"));
      const n = await tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'launch.opened' AND at > now() AT TIME ZONE 'UTC' - interval '1 minute'`);
      assert.equal(n[0]!.n, 0);
      assert.equal(posts.length, 1);
    });
  });
});
