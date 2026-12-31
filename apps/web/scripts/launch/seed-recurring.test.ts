// seed-recurring.ts (phase-13 plan §8.3 step 12, §12.1; interface check N9): the rows (today's first HOUSEKEEPING and
// BACKUP at 21:00 UTC, the manual BACKUP due now), the one signed kick (kid webwk, verified by a local receiver with
// the worker's own check), and the guards (a non-loopback database or worker without the allow-list and the window
// flag is refused before anything connects). The inserts on Postgres: seed-recurring.int.test.ts.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it } from "node:test";
import { parseKeyRing, restrictKeyRing, verifyInternal, WORKER_ACCEPTED_KIDS } from "@repo/contracts/internal/auth";
import { JOB_MAX_ATTEMPTS, JOB_PRIORITY } from "@repo/contracts/internal/jobs";
import { KICK_PATH, KickBodyV1 } from "@repo/contracts/internal/kick";
import { assertKickTarget, firstRunAt, kickBody, main, parseArgs, plannedRows, sendKick } from "./seed-recurring";

const key = () => randomBytes(32).toString("base64url");
const RING = `web:${key()},webwk:${key()}`;

describe("seed-recurring rows", () => {
  it("today's 21:00 UTC before it, tomorrow's after it (21:00 itself is today's)", () => {
    assert.equal(firstRunAt(new Date("2026-12-20T04:12:00Z")).toISOString(), "2026-12-20T21:00:00.000Z");
    assert.equal(firstRunAt(new Date("2026-12-20T21:00:00Z")).toISOString(), "2026-12-20T21:00:00.000Z");
    assert.equal(firstRunAt(new Date("2026-12-20T21:00:01Z")).toISOString(), "2026-12-21T21:00:00.000Z");
  });

  it("the first HOUSEKEEPING and BACKUP rows; --backup-now adds a manual BACKUP due now", () => {
    const now = new Date("2026-12-20T04:12:09.500Z");
    assert.deepEqual(plannedRows(now), [
      {
        kind: "HOUSEKEEPING",
        priority: JOB_PRIORITY.HOUSEKEEPING,
        payload: { v: 1, day: "2026-12-20" },
        dedupeKey: "housekeeping:2026-12-20",
        runAt: new Date("2026-12-20T21:00:00.000Z"),
        maxAttempts: JOB_MAX_ATTEMPTS.HOUSEKEEPING,
      },
      {
        kind: "BACKUP",
        priority: JOB_PRIORITY.HOUSEKEEPING,
        payload: { v: 1, day: "2026-12-20" },
        dedupeKey: "backup:2026-12-20",
        runAt: new Date("2026-12-20T21:00:00.000Z"),
        maxAttempts: JOB_MAX_ATTEMPTS.BACKUP,
      },
    ]);
    const manual = plannedRows(now, { backupNow: true })[2]!;
    assert.deepEqual(manual, {
      kind: "BACKUP",
      priority: JOB_PRIORITY.HOUSEKEEPING,
      payload: { v: 1, day: "2026-12-20", manual: true },
      dedupeKey: "backup:manual:20261220T041209Z",
      runAt: now,
      maxAttempts: JOB_MAX_ATTEMPTS.BACKUP,
    });
  });

  it("one kick: reason cron_backstop, both kinds, the earliest runAt", () => {
    const now = new Date("2026-12-20T04:12:09.000Z");
    assert.deepEqual(kickBody(plannedRows(now)), { v: 1, reason: "cron_backstop", kinds: ["HOUSEKEEPING", "BACKUP"], runAt: "2026-12-20T21:00:00.000Z" });
    assert.equal(kickBody(plannedRows(now, { backupNow: true })).runAt, now.toISOString());
  });

  it("arguments", () => {
    assert.deepEqual(parseArgs([]), { apply: false, backupNow: false, kick: true, urlEnv: "PROD_DIRECT_URL" });
    assert.deepEqual(parseArgs(["--apply", "--backup-now", "--no-kick", "--url-env", "DATABASE_URL", "--i-am-in-the-window"]), {
      apply: true,
      backupNow: true,
      kick: false,
      urlEnv: "DATABASE_URL",
    });
    assert.throws(() => parseArgs(["--url-env", "postgres://x"]), /variable name/);
    assert.throws(() => parseArgs(["--force"]), /unknown option/);
  });
});

describe("seed-recurring guards", () => {
  it("the worker: loopback, else listed + the window flag + https", () => {
    assert.equal(assertKickTarget("http://127.0.0.1:5903", {}, []), "127.0.0.1");
    assert.throws(() => assertKickTarget("https://ws-chess.playchess.tech", {}, []), /not in LAUNCH_ALLOWED_HOSTS/);
    assert.throws(() => assertKickTarget("https://ws-chess.playchess.tech", { LAUNCH_ALLOWED_HOSTS: "ws-chess.playchess.tech" }, []), /--i-am-in-the-window/);
    assert.throws(() => assertKickTarget("http://ws-chess.playchess.tech", { LAUNCH_ALLOWED_HOSTS: "ws-chess.playchess.tech" }, ["--i-am-in-the-window"]), /https only/);
    assert.equal(assertKickTarget("https://ws-chess.playchess.tech", { LAUNCH_ALLOWED_HOSTS: "ws-chess.playchess.tech" }, ["--i-am-in-the-window"]), "ws-chess.playchess.tech");
  });

  it("main refuses a Neon database without the allow-list and the flag, before connecting, and prints no URL", async () => {
    const lines: string[] = [];
    const neon = "postgresql://owner@ep-calm-1.us-east-1.aws.neon.tech/neondb";
    assert.equal(await main(["--apply"], { PROD_DIRECT_URL: neon, ANALYSIS_WORKER_URL: "http://127.0.0.1:5903" }, (s) => lines.push(s)), 2);
    assert.equal(await main(["--apply"], { PROD_DIRECT_URL: neon, LAUNCH_ALLOWED_HOSTS: "ep-calm-1.us-east-1.aws.neon.tech", ANALYSIS_WORKER_URL: "http://127.0.0.1:5903" }, (s) => lines.push(s)), 2);
    assert.ok(lines.every((l) => l.startsWith("seed-recurring: refused")), lines.join("\n"));
    assert.ok(!lines.join("\n").includes("owner@"));
  });

  it("main: a missing worker URL is refused unless --no-kick; the dry run writes nothing", async () => {
    const lines: string[] = [];
    const local = "postgresql://nobody@127.0.0.1:1/none";
    assert.equal(await main([], { PROD_DIRECT_URL: local }, (s) => lines.push(s)), 2);
    lines.length = 0;
    assert.equal(await main(["--no-kick", "--backup-now"], { PROD_DIRECT_URL: local }, (s) => lines.push(s)), 0);
    assert.match(lines.join("\n"), /dry run on 127\.0\.0\.1:1\/none/);
    assert.match(lines.join("\n"), /backup:manual:/);
    assert.match(lines.at(-1)!, /nothing written/);
  });
});

describe("the kick", () => {
  it("is signed with webwk and verifies with the worker's own check; a missing key or a 401 is a failure, never a throw", async () => {
    const workerRing = restrictKeyRing(parseKeyRing(RING), WORKER_ACCEPTED_KIDS);
    const seen: { kid: string; body: unknown }[] = [];
    const server = createServer((req, res) => {
      let raw = "";
      req.on("data", (c: Buffer) => (raw += c.toString("utf8")));
      req.on("end", () => {
        const v = verifyInternal({ headers: req.headers, method: req.method ?? "", path: req.url ?? "", body: raw, keys: workerRing, nowMs: Date.now() });
        if (!v.ok || req.url !== KICK_PATH) {
          res.writeHead(401).end();
          return;
        }
        seen.push({ kid: v.kid, body: KickBodyV1.parse(JSON.parse(raw)) });
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ draining: false, nextRunAt: null }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const body = kickBody(plannedRows(new Date("2026-12-20T04:00:00Z")));
      assert.deepEqual(await sendKick(origin, body, { INTERNAL_API_SECRET: RING }), { ok: true, status: 200 });
      assert.deepEqual(seen, [{ kid: "webwk", body }]);
      assert.deepEqual(await sendKick(origin, body, { INTERNAL_API_SECRET: `web:${key()}` }), { ok: false, reason: "INTERNAL_API_SECRET has no webwk key" });
      assert.deepEqual(await sendKick(origin, body, { INTERNAL_API_SECRET: `web:${key()},webwk:${key()}` }), { ok: false, reason: "http_error", status: 401 });
      assert.deepEqual(await sendKick(origin, body, {}), { ok: false, reason: "INTERNAL_API_SECRET has no webwk key" });
      assert.deepEqual(await sendKick(origin, body, { INTERNAL_API_SECRET: "webwk:short" }), { ok: false, reason: "INTERNAL_API_SECRET is unset or malformed" });
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
    assert.equal((await sendKick("http://127.0.0.1:1", kickBody(plannedRows(new Date())), { INTERNAL_API_SECRET: RING })).ok, false);
  });
});
