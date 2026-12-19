// The socket → web tournament client (phase-12 plan §7.4 INT-9/10/11, D12-15) against a local HTTP server that checks
// signatures the way the web does (WEB/lib/auth/internal-socket.ts: kid `ws`, full-body HMAC, an in-memory replay
// guard): kid `ws` on every call, bodies in the contract's key order, the `{ data }` envelope parsed with the
// contracts, the retry classification, and an identical retry never signed twice in one second (the web would refuse
// it as a replay). A 401 is signed again once in a fresh second: another socket process may have sent the identical
// request in the same second (INTEGRATE-2); a second 401 is permanent.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { after, before, describe, test } from "node:test";
import { ReplayGuard, parseKeyRing, verifyInternal } from "@repo/contracts/internal/auth";
import { SILENT_LOGGER, createMemoryMetrics } from "../../src/ports";
import { SOCKET_KID, WebCallError, createTournamentWeb } from "../../src/tournaments/internalClient";
import { SLUG } from "./support";

const RING = `ws:${randomBytes(32).toString("base64")}`;

interface Seen {
  method: string;
  path: string;
  kid: string | null;
  ts: string | null;
  body: string;
  verdict: string;
}

describe("tournament web client (kid ws)", () => {
  const seen: Seen[] = [];
  /** Answers per path, consumed in order; the last one repeats. */
  const plan = new Map<string, { status: number; body: unknown }[]>();
  const replay = new ReplayGuard();
  let server: Server;
  let baseUrl = "";

  before(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        const path = req.url ?? "/";
        const v = verifyInternal({ headers: req.headers, method: req.method ?? "GET", path, body, keys: parseKeyRing(RING), nowMs: Date.now(), replay });
        const kidHeader = req.headers["x-rc-kid"];
        const tsHeader = req.headers["x-rc-ts"];
        seen.push({
          method: req.method ?? "GET",
          path,
          kid: typeof kidHeader === "string" ? kidHeader : null,
          ts: typeof tsHeader === "string" ? tsHeader : null,
          body,
          verdict: v.ok ? "ok" : v.reason,
        });
        if (!v.ok) {
          res.writeHead(401, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: { code: "unauthorized" } }));
          return;
        }
        const answers = plan.get(path) ?? [{ status: 404, body: { error: { code: "not_found" } } }];
        const answer = answers.length > 1 ? answers.shift()! : answers[0]!;
        res.writeHead(answer.status, { "content-type": "application/json" });
        res.end(JSON.stringify(answer.body));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  });

  after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const client = () =>
    createTournamentWeb({ baseUrl, keys: parseKeyRing(RING), now: () => Date.now(), log: SILENT_LOGGER, metrics: createMemoryMetrics() });

  test("INT-11b: signed with kid ws, the body in the contract's key order, the envelope parsed", async () => {
    const path = `/api/internal/tournaments/${SLUG}/finalize`;
    plan.set(path, [{ status: 200, body: { data: { finalVersion: 7, podium: [] } } }]);
    const at = new Date("2026-12-06T20:18:30.000Z");
    const out = await client().finalize(SLUG, at, true);
    assert.deepEqual(out, { finalVersion: 7, podium: [] });
    const call = seen.filter((s) => s.path === path).at(-1)!;
    assert.deepEqual([call.method, call.kid, call.verdict], ["POST", SOCKET_KID, "ok"]);
    assert.equal(call.body, JSON.stringify({ v: 1, at: at.toISOString(), forced: true }));
  });

  test("an identical retry right after a 503 is signed in a later second, so the web does not refuse it as a replay", async () => {
    const path = `/api/internal/tournaments/${SLUG}/start`;
    plan.set(path, [
      { status: 503, body: { error: { code: "unavailable" } } },
      { status: 200, body: { data: { outcome: "noop", status: "lobby" } } },
    ]);
    const web = client();
    const at = new Date("2026-12-06T19:00:00.000Z");
    const first = await web.start(SLUG, at).then(
      () => null,
      (e: unknown) => e,
    );
    assert.ok(first instanceof WebCallError && first.transient, "a 503 is worth retrying");
    const t0 = Date.now();
    const second = await web.start(SLUG, at); // the same body at once, as a 250 ms fast-profile retry would send it
    assert.deepEqual(second, { outcome: "noop", status: "lobby" });
    const calls = seen.filter((s) => s.path === path);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls.map((c) => c.verdict), ["ok", "ok"], "the retry verified (no replay refusal)");
    assert.equal(calls[0]!.body, calls[1]!.body);
    assert.ok(Number(calls[1]!.ts) > Number(calls[0]!.ts), "a new signing second");
    assert.ok(Date.now() - t0 <= 1_100, "it waits at most until the next second");
  });

  test("two socket processes, the identical request in the same second: the refused one signs again and gets its answer", async () => {
    const path = "/api/internal/tournaments/schedule";
    plan.set(path, [{ status: 200, body: { data: { items: [] } } }]);
    const before = seen.length;
    // Two clients = two processes with the same `ws` key; both send INT-9 at boot.
    const [a, b] = await Promise.all([client().schedule(), client().schedule()]);
    assert.deepEqual([a, b], [[], []]);
    const calls = seen.slice(before).filter((s) => s.path === path);
    const refused = calls.filter((c) => c.verdict !== "ok");
    const ok = calls.filter((c) => c.verdict === "ok");
    assert.equal(ok.length, 2, "both processes got the schedule");
    assert.ok(refused.length <= 1, "at most the one same-second duplicate was refused");
    if (refused.length === 1) {
      const retried = ok.find((c) => c.ts !== refused[0]!.ts);
      assert.ok(retried && Number(retried.ts) > Number(refused[0]!.ts), "the refused process signed again in a later second");
    }
  });

  test("a wrong key: refused twice (the second time in a fresh second), then permanent", async () => {
    const path = "/api/internal/tournaments/schedule";
    const before = seen.length;
    const wrong = createTournamentWeb({
      baseUrl,
      keys: parseKeyRing(`ws:${randomBytes(32).toString("base64")}`),
      now: () => Date.now(),
      log: SILENT_LOGGER,
      metrics: createMemoryMetrics(),
    });
    const err = await wrong.schedule().then(
      () => null,
      (e: unknown) => e,
    );
    assert.ok(err instanceof WebCallError && err.status === 401 && !err.transient);
    const calls = seen.slice(before).filter((s) => s.path === path);
    assert.equal(calls.length, 2);
    assert.ok(Number(calls[1]!.ts) > Number(calls[0]!.ts));
  });

  test("4xx and a body that does not parse are permanent; the network is transient; a newer item version is ignored", async () => {
    const pairings = `/api/internal/tournaments/${SLUG}/pairings`;
    plan.set(pairings, [{ status: 409, body: { error: { code: "conflict" } } }]);
    const web = client();
    const refused = await web.pairings(SLUG, [{ whiteRef: "c".padEnd(25, "a"), blackRef: "c".padEnd(25, "b"), clientPairId: "pair-0001" }]).then(
      () => null,
      (e: unknown) => e,
    );
    assert.ok(refused instanceof WebCallError && !refused.transient && refused.status === 409);
    assert.equal(
      seen.filter((s) => s.path === pairings).at(-1)!.body,
      JSON.stringify({ v: 1, pairs: [{ whiteRef: "c".padEnd(25, "a"), blackRef: "c".padEnd(25, "b"), clientPairId: "pair-0001" }] }),
    );
    plan.set("/api/internal/tournaments/schedule", [{ status: 200, body: { data: { items: [{ v: 2, slug: SLUG }] } } }]);
    assert.deepEqual(await web.schedule(), [], "an item of a newer version is logged and ignored");
    plan.set("/api/internal/tournaments/schedule", [{ status: 200, body: { data: { items: "nope" } } }]);
    const bad = await web.schedule().then(
      () => null,
      (e: unknown) => e,
    );
    assert.ok(bad instanceof WebCallError && bad.reason === "invalid_body" && !bad.transient);
    const offline = createTournamentWeb({ baseUrl: "http://127.0.0.1:9", keys: parseKeyRing(RING), now: () => Date.now(), log: SILENT_LOGGER, metrics: createMemoryMetrics() });
    const down = await offline.schedule().then(
      () => null,
      (e: unknown) => e,
    );
    assert.ok(down instanceof WebCallError && down.reason === "network" && down.transient);
  });
});
