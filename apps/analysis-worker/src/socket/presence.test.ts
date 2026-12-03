// The worker's presence query (FIX-1, verify-1 M7): `POST /internal/presence` signed with kid `wk` over the exact body,
// a fresh nonce per request (two identical queries in one second must not be one signature), chunks of 50, and fail
// open (an unreachable or refusing socket → nobody online). Served here by a local HTTP server that verifies the
// signature with the contracts' own verifier and the path policy.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { describe, it } from "node:test";
import { kidMayCall, parseKeyRing, ReplayGuard, verifyInternal } from "@repo/contracts/internal/auth";
import { socketPresence } from "./presence";

const ring = parseKeyRing(`wk:${randomBytes(32).toString("base64")}`);

describe("socket presence (worker side)", () => {
  it("signs as wk, a nonce per request, chunks of 50; answers the online refs", async () => {
    const replay = new ReplayGuard();
    const seen: { refs: string[]; nonce: string }[] = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const raw = Buffer.concat(chunks);
        const v = verifyInternal({ headers: req.headers, method: req.method!, path: req.url!, body: raw, keys: ring, nowMs: Date.now(), replay });
        if (!v.ok || !kidMayCall(v.kid, "/internal/presence")) {
          res.writeHead(401).end();
          return;
        }
        const body = JSON.parse(raw.toString("utf8")) as { userRefs: string[]; nonce: string };
        seen.push({ refs: body.userRefs, nonce: body.nonce });
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ v: 1, online: body.userRefs.filter((r) => r.endsWith("1")) }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const port = (server.address() as { port: number }).port;
    try {
      const online = socketPresence({ baseUrl: `http://127.0.0.1:${port}`, keys: ring, nowMs: () => Date.now() });
      const refs = Array.from({ length: 60 }, (_, i) => `cuser${String(i).padStart(20, "0")}`);
      const got = await online(refs);
      assert.deepEqual([...got].sort(), refs.filter((r) => r.endsWith("1")).sort());
      assert.deepEqual(seen.map((s) => s.refs.length), [50, 10]);
      const again = await online([refs[1]!]);
      const twice = await online([refs[1]!]);
      assert.deepEqual([[...again], [...twice]], [[refs[1]], [refs[1]]], "the same query twice in one second is not a replay");
      assert.equal(new Set(seen.map((s) => s.nonce)).size, seen.length);
    } finally {
      server.close();
    }
  });

  it("fails open: an unreachable socket → nobody online", async () => {
    const online = socketPresence({ baseUrl: "http://127.0.0.1:9", keys: ring, nowMs: () => Date.now() });
    assert.equal((await online(["cuser00000000000000000001"])).size, 0);
  });
});
