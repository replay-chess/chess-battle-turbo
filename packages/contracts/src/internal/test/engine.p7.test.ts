// P7's worker contracts (phase-07 plan §7.7, §7.8, D9, D24; interface check §2, §3): `/engine/analyse` (body, response,
// errors, who may call it, a signed round trip) and the REVIEW_TEXT job (kind, payload, attempts, dedupe key, kick).
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, it } from "node:test";
import {
  INTERNAL_KIDS,
  parseKeyRing,
  signInternal,
  verifyInternal,
  WORKER_ACCEPTED_KIDS,
  WORKER_INTERNAL_PATHS,
  WORKER_POLICY,
  workerKidMayCall,
} from "../auth";
import {
  ENGINE_ANALYSE_BODY_MAX_BYTES,
  ENGINE_ANALYSE_ERROR_STATUS,
  ENGINE_ANALYSE_PATH,
  ENGINE_MOVES_MAX,
  ENGINE_NODES_DEFAULT,
  ENGINE_NODES_MAX,
  ENGINE_NODES_MIN,
  EngineAnalyseBody,
  EngineAnalyseError,
  EngineAnalyseResponse,
} from "../engine";
import {
  JOB_KINDS,
  JOB_MAX_ATTEMPTS,
  JOB_PAYLOADS,
  JOB_PRIORITY,
  P3_JOB_KINDS,
  P4_JOB_KINDS,
  P5_JOB_KINDS,
  P6_JOB_KINDS,
  P7_JOB_KINDS,
  PAYLOAD_V_MAX_OF,
  readJobPayload,
  REVIEW_TEXT_BACKOFF_SEC,
  REVIEW_TEXT_PROMPT_VERSION,
  ReviewTextPayloadV1,
  reviewTextDedupeKey,
  RUN_JOB_KINDS,
} from "../jobs";
import { KICK_BODY_MAX_BYTES, KICK_REASONS, KickBodyV1 } from "../kick";

// The design game G-01 after 18…Bg3 (phase-07 plan §8.2), White to move.
const G01_FEN = "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19";

describe("P7 /engine/analyse contract", () => {
  it("is a worker path the web (webwk) and ops (opswk) may call, never ws, wk, web or ops", () => {
    assert.equal(ENGINE_ANALYSE_PATH, "/engine/analyse");
    assert.ok((WORKER_INTERNAL_PATHS as readonly string[]).includes(ENGINE_ANALYSE_PATH));
    assert.equal(workerKidMayCall("webwk", ENGINE_ANALYSE_PATH), true);
    assert.equal(workerKidMayCall("opswk", ENGINE_ANALYSE_PATH), true);
    for (const kid of ["ws", "wk", "web", "ops", "evil"]) assert.equal(workerKidMayCall(kid, ENGINE_ANALYSE_PATH), false, kid);
    // The receiver set is unchanged: the worker's ring still holds ws, webwk and opswk only.
    assert.deepEqual([...WORKER_ACCEPTED_KIDS].sort(), ["opswk", "webwk", "ws"]);
    for (const kid of INTERNAL_KIDS) {
      for (const path of WORKER_POLICY[kid]) assert.ok((WORKER_INTERNAL_PATHS as readonly string[]).includes(path), `${kid} ${path}`);
    }
    // The P4 rows keep their place; P7 only appends.
    assert.deepEqual(WORKER_POLICY.webwk.slice(0, 4), ["/internal/analysis/kick", "/internal/metrics", "/internal/provider/chesscom/lookup", "/internal/dev/fault"]);
    assert.deepEqual([...WORKER_POLICY.ws], ["/internal/analysis/kick"]);
  });

  it("a webwk-signed search verifies on the worker ring; a web-signed one does not", () => {
    const webwk = randomBytes(32).toString("base64");
    const worker = parseKeyRing(`wk:${randomBytes(32).toString("base64")},webwk:${webwk}`);
    const body = JSON.stringify(EngineAnalyseBody.parse({ v: 1, fen: G01_FEN, multipv: 2, reqId: "req-1:t0" }));
    const nowMs = 1_793_563_200_000;
    const headers = signInternal({ keys: parseKeyRing(`webwk:${webwk}`), method: "POST", path: ENGINE_ANALYSE_PATH, body, nowMs });
    assert.deepEqual(verifyInternal({ headers, method: "POST", path: ENGINE_ANALYSE_PATH, body, keys: worker, nowMs }), { ok: true, kid: "webwk" });
    const asWeb = signInternal({ keys: parseKeyRing(`web:${randomBytes(32).toString("base64")}`), method: "POST", path: ENGINE_ANALYSE_PATH, body, nowMs });
    assert.equal(verifyInternal({ headers: asWeb, method: "POST", path: ENGINE_ANALYSE_PATH, body, keys: worker, nowMs }).ok, false);
  });

  it("the body: v 1, a bounded FEN, ≤ 12 UCI moves, multipv 1..3, nodes 50k..400k (default 250k), a request id", () => {
    const parsed = EngineAnalyseBody.parse({ v: 1, fen: G01_FEN, moves: ["c3d5", "f6d5"], multipv: 1, reqId: "c0ffee" });
    assert.equal(parsed.nodes, ENGINE_NODES_DEFAULT);
    assert.equal(ENGINE_NODES_DEFAULT, 250_000);
    assert.equal(EngineAnalyseBody.safeParse({ v: 1, fen: G01_FEN, multipv: 3, nodes: ENGINE_NODES_MAX, reqId: "a" }).success, true);
    assert.equal(EngineAnalyseBody.safeParse({ v: 1, fen: G01_FEN, multipv: 3, nodes: ENGINE_NODES_MAX + 1, reqId: "a" }).success, false, "above 400k is refused");
    assert.equal(EngineAnalyseBody.safeParse({ v: 1, fen: G01_FEN, multipv: 1, nodes: ENGINE_NODES_MIN - 1, reqId: "a" }).success, false);
    assert.equal(EngineAnalyseBody.safeParse({ v: 1, fen: G01_FEN, multipv: 4, reqId: "a" }).success, false);
    assert.equal(EngineAnalyseBody.safeParse({ v: 1, fen: G01_FEN, multipv: 0, reqId: "a" }).success, false);
    assert.equal(EngineAnalyseBody.safeParse({ v: 2, fen: G01_FEN, multipv: 1, reqId: "a" }).success, false);
    assert.equal(EngineAnalyseBody.safeParse({ v: 1, fen: G01_FEN, multipv: 1, reqId: "a", extra: 1 }).success, false, "strict");
    assert.equal(EngineAnalyseBody.safeParse({ v: 1, fen: G01_FEN, multipv: 1, reqId: "has space" }).success, false);
    assert.equal(EngineAnalyseBody.safeParse({ v: 1, fen: G01_FEN, multipv: 1, reqId: "a", moves: ["Nd5"] }).success, false, "UCI, not SAN");
    const tooMany = Array.from({ length: ENGINE_MOVES_MAX + 1 }, () => "e2e4");
    assert.equal(EngineAnalyseBody.safeParse({ v: 1, fen: G01_FEN, multipv: 1, reqId: "a", moves: tooMany }).success, false);
    // The largest legal body stays far under the worker's 1 KB cap.
    const largest = { v: 1, fen: "x".repeat(100), moves: Array.from({ length: ENGINE_MOVES_MAX }, () => "e7e8q"), multipv: 3, nodes: 400_000, reqId: "r".repeat(64) };
    assert.equal(EngineAnalyseBody.safeParse(largest).success, true);
    assert.ok(Buffer.byteLength(JSON.stringify(largest)) <= ENGINE_ANALYSE_BODY_MAX_BYTES);
  });

  it("the response: White-view lines with exactly one of cp and mate, UCI PVs, 1..3 lines", () => {
    const ok = {
      fen: G01_FEN,
      nodes: 250_112,
      depth: 19,
      cached: false,
      ms: 412,
      lines: [
        { cp: 270, mate: null, pvUci: ["f1f5", "g3h2", "g1h1"] },
        { cp: 35, mate: null, pvUci: ["d3e5"] },
      ],
    };
    assert.equal(EngineAnalyseResponse.safeParse(ok).success, true);
    assert.equal(EngineAnalyseResponse.safeParse({ ...ok, lines: [{ cp: null, mate: -2, pvUci: ["d1d2"] }] }).success, true);
    assert.equal(EngineAnalyseResponse.safeParse({ ...ok, lines: [{ cp: 10, mate: 3, pvUci: ["d1d2"] }] }).success, false, "both set");
    assert.equal(EngineAnalyseResponse.safeParse({ ...ok, lines: [{ cp: null, mate: null, pvUci: ["d1d2"] }] }).success, false, "neither set");
    assert.equal(EngineAnalyseResponse.safeParse({ ...ok, lines: [] }).success, false);
    assert.equal(EngineAnalyseResponse.safeParse({ ...ok, lines: [{ cp: 1, mate: null, pvUci: ["Rxf5"] }] }).success, false, "no SAN");
  });

  it("the error bodies map to the statuses of §7.7 (busy 503, timeout 504, illegal_* 422)", () => {
    assert.equal(ENGINE_ANALYSE_ERROR_STATUS.busy, 503);
    assert.equal(ENGINE_ANALYSE_ERROR_STATUS.timeout, 504);
    assert.equal(ENGINE_ANALYSE_ERROR_STATUS.illegal_position, 422);
    assert.equal(ENGINE_ANALYSE_ERROR_STATUS.illegal_moves, 422);
    assert.equal(ENGINE_ANALYSE_ERROR_STATUS.unauthorized, 401);
    assert.equal(ENGINE_ANALYSE_ERROR_STATUS.payload_too_large, 413);
    assert.equal(EngineAnalyseError.safeParse({ error: "illegal_moves", at: 1 }).success, true);
    assert.equal(EngineAnalyseError.safeParse({ error: "busy" }).success, true);
    assert.equal(EngineAnalyseError.safeParse({ error: "overloaded" }).success, false);
  });
});

describe("P7 job kind REVIEW_TEXT", () => {
  it("is an existing M3 kind, run by this build after the P3/P4/P5/P6 kinds, with 3 attempts and 30 s / 2 min back-off", () => {
    assert.deepEqual([...P7_JOB_KINDS], ["REVIEW_TEXT"]);
    assert.ok((JOB_KINDS as readonly string[]).includes("REVIEW_TEXT"));
    // P10 appends its I/O kinds after P7's (internal/test/jobs.p10.test.ts).
    assert.deepEqual([...RUN_JOB_KINDS].slice(0, 8), [...P3_JOB_KINDS, ...P4_JOB_KINDS, ...P5_JOB_KINDS, ...P6_JOB_KINDS, ...P7_JOB_KINDS]);
    // P6's per-kind payload ceiling (D-P6-FIX3-2): REVIEW_TEXT reads `v: 1` only.
    assert.equal(PAYLOAD_V_MAX_OF.REVIEW_TEXT, 1);
    assert.equal(JOB_MAX_ATTEMPTS.REVIEW_TEXT, 3);
    assert.deepEqual([...REVIEW_TEXT_BACKOFF_SEC], [30, 120]);
    assert.equal(JOB_PAYLOADS.REVIEW_TEXT, ReviewTextPayloadV1);
    // D24 priorities: page open = USER_OPENED, a live game just ended = GAME_ENDED, the dev backfill = BACKLOG.
    assert.ok(JOB_PRIORITY.USER_OPENED > JOB_PRIORITY.GAME_ENDED && JOB_PRIORITY.GAME_ENDED > JOB_PRIORITY.BACKLOG);
  });

  it("the payload is {v:1, gameId, color, promptVersion, llm} with a decimal-string id", () => {
    const p = { v: 1, gameId: "42", color: "w", promptVersion: 1, llm: true };
    assert.deepEqual(ReviewTextPayloadV1.parse(p), p);
    assert.deepEqual(ReviewTextPayloadV1.parse({ ...p, extra: true }), p, "an older reader strips unknown fields");
    assert.equal(ReviewTextPayloadV1.safeParse({ ...p, gameId: 42 }).success, false, "ids travel as text");
    assert.equal(ReviewTextPayloadV1.safeParse({ ...p, color: "white" }).success, false);
    assert.equal(ReviewTextPayloadV1.safeParse({ ...p, promptVersion: 0 }).success, false);
    assert.equal(ReviewTextPayloadV1.safeParse({ ...p, llm: "yes" }).success, false);
    assert.equal(ReviewTextPayloadV1.safeParse({ v: 1, gameId: "42", color: "b", promptVersion: 1 }).success, false, "llm is required");
  });

  it("an older reader releases a newer payload and fails a broken one", () => {
    assert.deepEqual(readJobPayload("REVIEW_TEXT", { v: 2, gameId: "42", color: "w", promptVersion: 2, llm: true, model: "x" }), { ok: false, reason: "newer" });
    assert.deepEqual(readJobPayload("REVIEW_TEXT", { v: 1, gameId: "42" }), { ok: false, reason: "invalid" });
    assert.equal(readJobPayload("REVIEW_TEXT", { v: 1, gameId: "42", color: "b", promptVersion: 1, llm: false }).ok, true);
  });

  it("one prompt version for the web enqueue and the worker: an integer inside the payload's range", () => {
    assert.ok(Number.isInteger(REVIEW_TEXT_PROMPT_VERSION) && REVIEW_TEXT_PROMPT_VERSION >= 1 && REVIEW_TEXT_PROMPT_VERSION <= 9_999);
    assert.equal(reviewTextDedupeKey(1n, "w", REVIEW_TEXT_PROMPT_VERSION), `review_text:1:w:v${REVIEW_TEXT_PROMPT_VERSION}`);
  });

  it("dedupe key: review_text:<gameId>:<color>:v<promptVersion>, ≤ 120 characters", () => {
    assert.equal(reviewTextDedupeKey(42n, "w", 1), "review_text:42:w:v1");
    assert.equal(reviewTextDedupeKey("42", "b", 3), "review_text:42:b:v3");
    assert.notEqual(reviewTextDedupeKey(42, "w", 1), reviewTextDedupeKey(42, "b", 1), "one row per side");
    assert.notEqual(reviewTextDedupeKey(42, "w", 1), reviewTextDedupeKey(42, "w", 2), "a new prompt version writes again");
    assert.throws(() => reviewTextDedupeKey(42, "w", 0));
    assert.throws(() => reviewTextDedupeKey(42, "x" as "w", 1));
    assert.ok(reviewTextDedupeKey("9223372036854775807", "b", 9_999).length <= 120);
  });

  it("a kick may say review_text and name REVIEW_TEXT within the body limit", () => {
    assert.ok((KICK_REASONS as readonly string[]).includes("review_text"));
    // Append-only: the P3/P4 reasons keep their positions.
    assert.deepEqual(KICK_REASONS.slice(0, 13), [
      "live_end", "bot_end", "opened", "retry", "regrade", "stale_queue", "backfill", "boot", "cron_backstop", "smoke", "test",
      "import", "import_retry",
    ]);
    const body = { v: 1, reason: "review_text", kinds: ["REVIEW_TEXT"] };
    assert.equal(KickBodyV1.safeParse(body).success, true);
    assert.ok(Buffer.byteLength(JSON.stringify(body)) <= KICK_BODY_MAX_BYTES);
  });
});
