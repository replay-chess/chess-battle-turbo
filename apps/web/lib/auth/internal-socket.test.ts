// The socket's own HMAC on web routes (phase-12 plan §7.4, D12-15; interface check §1.2): kid `ws` only, only on the
// four INT ids, a fresh timestamp, the full signature over METHOD, path + query and the body bytes, a replay refused,
// and the static token never accepted on these ids.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, it } from "node:test";
import { HEADER_KID, HEADER_SIG, HEADER_TS, parseKeyRing, signInternal } from "@repo/contracts/internal/auth";
import { ApiError } from "@/lib/api/api-error";
import { verifyInternalRequest, INTERNAL_TOKEN_HEADER } from "./internal";
import { SOCKET_KID, SOCKET_SIGNED_ROUTE_IDS, requireSocketSignature, socketSignedHeadersOk } from "./internal-socket";

const key = (kid: string) => `${kid}:${randomBytes(32).toString("base64")}`;
const WS = key("ws");
const WEB = key("web");
const WK = key("wk");
const env = { INTERNAL_API_SECRET: `${WEB},${WS},${WK}` };
const NOW = Date.parse("2026-12-03T12:00:00Z");
const PATH = "/api/internal/tournaments/sunday-fischer-cup-4yp/finalize";
const BODY = JSON.stringify({ v: 1, at: "2026-12-03T12:00:00.000Z", forced: false });

function sign(secret: string, kid: string, opts: { method?: string; path?: string; body?: string; nowMs?: number } = {}) {
  return new Headers(
    signInternal({ keys: parseKeyRing(secret), kid, method: opts.method ?? "POST", path: opts.path ?? PATH, body: opts.body ?? BODY, nowMs: opts.nowMs ?? NOW }),
  );
}
const req = (headers: Headers, path = PATH, method = "POST") => ({ headers, method, url: `https://web.test${path}` });
const unauthorized = (fn: () => void) => assert.throws(fn, (e: unknown) => e instanceof ApiError && e.code === "unauthorized");

describe("socket-signed internal routes (kid ws)", () => {
  it("covers exactly INT-9, INT-10, INT-11a and INT-11b", () => {
    assert.equal(SOCKET_KID, "ws");
    assert.deepEqual([...SOCKET_SIGNED_ROUTE_IDS].sort(), [
      "internal.tournaments.finalize",
      "internal.tournaments.pairings",
      "internal.tournaments.schedule",
      "internal.tournaments.start",
    ]);
  });

  it("stage 1: well-formed `ws` headers with a fresh timestamp and a `ws` key in the ring", () => {
    assert.equal(socketSignedHeadersOk(sign(WS, "ws"), env, NOW), true);
    assert.equal(socketSignedHeadersOk(sign(WS, "ws"), env, NOW + 59_000), true);
    assert.equal(socketSignedHeadersOk(sign(WS, "ws"), env, NOW + 61_000), false, "stale (> 60 s)");
    assert.equal(socketSignedHeadersOk(sign(WEB, "web"), env, NOW), false, "the web's kid");
    assert.equal(socketSignedHeadersOk(sign(WK, "wk"), env, NOW), false, "the worker's kid");
    assert.equal(socketSignedHeadersOk(sign(WS, "ws"), { INTERNAL_API_SECRET: `${WEB},${WK}` }, NOW), false, "no ws key on the web");
    assert.equal(socketSignedHeadersOk(sign(WS, "ws"), { INTERNAL_API_SECRET: "not a ring" }, NOW), false, "a malformed ring");
    const h = sign(WS, "ws");
    h.set(HEADER_SIG, "short");
    assert.equal(socketSignedHeadersOk(h, env, NOW), false, "a malformed signature");
    const noTs = sign(WS, "ws");
    noTs.delete(HEADER_TS);
    assert.equal(socketSignedHeadersOk(noTs, env, NOW), false);
  });

  it("verifyInternalRequest routes the four ids to the socket check and never accepts the static token there", () => {
    const signedReq = new Request(`https://web.test${PATH}`, { method: "POST", headers: sign(WS, "ws", { nowMs: Date.now() }) });
    assert.equal(verifyInternalRequest(signedReq, "internal.tournaments.finalize", env), true);
    const token = new Request(`https://web.test${PATH}`, { method: "POST", headers: { [INTERNAL_TOKEN_HEADER]: "secret-token-value-0123456789" } });
    assert.equal(verifyInternalRequest(token, "internal.tournaments.finalize", { ...env, INTERNAL_API_SECRET: "secret-token-value-0123456789" }), false);
    assert.equal(verifyInternalRequest(signedReq, "internal.emit", env), false, "a socket signature is not a pass elsewhere");
  });

  it("stage 2: the full signature over the method, the path with its query and the exact body; a replay is refused", () => {
    const h = sign(WS, "ws", { body: BODY });
    requireSocketSignature(req(h), JSON.parse(BODY), env, NOW);
    unauthorized(() => requireSocketSignature(req(h), JSON.parse(BODY), env, NOW));
    unauthorized(() => requireSocketSignature(req(sign(WS, "ws", { body: BODY, nowMs: NOW - 1_000 })), { ...JSON.parse(BODY), forced: true }, env, NOW));
    unauthorized(() => requireSocketSignature(req(sign(WS, "ws", { nowMs: NOW - 2_000 }), "/api/internal/tournaments/other-arena-abc/finalize"), JSON.parse(BODY), env, NOW));
    unauthorized(() => requireSocketSignature(req(sign(WS, "ws", { nowMs: NOW - 3_000 }), PATH, "PUT"), JSON.parse(BODY), env, NOW));
    unauthorized(() => requireSocketSignature(req(sign(WEB, "web", { nowMs: NOW - 4_000 })), JSON.parse(BODY), env, NOW));
    const forgedKey = key("ws");
    unauthorized(() => requireSocketSignature(req(sign(forgedKey, "ws", { nowMs: NOW - 5_000 })), JSON.parse(BODY), env, NOW));
    unauthorized(() => requireSocketSignature(req(sign(WS, "ws", { nowMs: NOW - 6_000 })), JSON.parse(BODY), { INTERNAL_API_SECRET: WEB }, NOW));
  });

  it("a GET (INT-9) signs the empty body and the query", () => {
    const path = "/api/internal/tournaments/schedule";
    const h = sign(WS, "ws", { method: "GET", path, body: "", nowMs: NOW - 7_000 });
    requireSocketSignature(req(h, path, "GET"), undefined, env, NOW);
    const q = sign(WS, "ws", { method: "GET", path, body: "", nowMs: NOW - 8_000 });
    unauthorized(() => requireSocketSignature(req(q, `${path}?all=1`, "GET"), undefined, env, NOW));
    assert.equal(h.get(HEADER_KID), "ws");
  });
});
