import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError } from "./api-error";
import { dbErrorCodeOf, isRetryableConnectionError, mapPrismaError, prismaCodeOf, retryRead, withConnectionRetry } from "./prisma-errors";

const err = (fields: Record<string, unknown>) => Object.assign(new Error("prisma"), fields);

describe("prisma error mapping", () => {
  it("reads code or errorCode", () => {
    assert.equal(prismaCodeOf(err({ code: "P2002" })), "P2002");
    assert.equal(prismaCodeOf(err({ errorCode: "P1001" })), "P1001");
    assert.equal(prismaCodeOf(err({ code: "ECONNRESET" })), null);
    assert.equal(prismaCodeOf("P2002"), null);
  });
  it("maps the four families", () => {
    const conflict = mapPrismaError(err({ code: "P2002", meta: { target: ["email"] } }))!;
    assert.ok(conflict instanceof ApiError);
    assert.equal(conflict.status, 409);
    assert.deepEqual(conflict.details, { target: ["email"] });
    assert.equal(mapPrismaError(err({ code: "P2025" }))!.code, "not_found");
    for (const code of ["P2024", "P2028", "P1001", "P1017", "P1008"]) {
      const mapped = mapPrismaError(err({ code }))!;
      assert.equal(mapped.code, "unavailable", code);
      assert.equal(mapped.retryAfterSec, 2);
    }
    assert.equal(mapPrismaError(err({ code: "P2003" })), null);
    assert.equal(mapPrismaError(new Error("x")), null);
  });
  it("retries a GET once on P1001/P1017 after 300 ms", async () => {
    assert.equal(isRetryableConnectionError(err({ code: "P1017" })), true);
    const sleeps: number[] = [];
    let calls = 0;
    const value = await withConnectionRetry(
      "GET",
      async () => {
        calls += 1;
        if (calls === 1) throw err({ errorCode: "P1001" });
        return "ok";
      },
      async (ms) => {
        sleeps.push(ms);
      },
    );
    assert.equal(value, "ok");
    assert.deepEqual(sleeps, [300]);
  });
  it("never retries a write or a non-connection error", async () => {
    let calls = 0;
    const failing = async () => {
      calls += 1;
      throw err({ code: "P1001" });
    };
    await assert.rejects(withConnectionRetry("POST", failing, async () => undefined));
    assert.equal(calls, 1);
    calls = 0;
    await assert.rejects(
      withConnectionRetry("GET", async () => {
        calls += 1;
        throw err({ code: "P2002" });
      }, async () => undefined),
    );
    assert.equal(calls, 1);
  });

  it("regression: staging 2026-12-04 F2 — every read statement gets one retry on a dead connection (pages too); writes never", async () => {
    for (const code of ["P1001", "P1017", "P1008"]) {
      let calls = 0;
      const slept: number[] = [];
      const retried: string[] = [];
      const out = await retryRead(
        false,
        async () => {
          calls++;
          if (calls === 1) throw err({ code });
          return "rows";
        },
        async (ms) => void slept.push(ms),
        (c) => retried.push(c),
      );
      assert.equal(out, "rows", code);
      assert.equal(calls, 2);
      assert.deepEqual(slept, [300]);
      assert.deepEqual(retried, [code]);
    }
    // A write, a pool timeout (load, not a dead socket) or a query error: thrown at once.
    for (const [write, code] of [[true, "P1017"], [false, "P2024"], [false, "P2002"]] as const) {
      let calls = 0;
      const e = await retryRead(write, async () => {
        calls++;
        throw err({ code });
      }, async () => undefined).catch((x: unknown) => x);
      assert.equal(prismaCodeOf(e), code);
      assert.equal(calls, 1, `${write ? "write" : "read"} ${code}`);
    }
    // Two failures: the second error is the answer.
    let n = 0;
    const twice = await retryRead(false, async () => {
      n++;
      throw err({ code: n === 1 ? "P1017" : "P1008" });
    }, async () => undefined).catch((x: unknown) => x);
    assert.equal(prismaCodeOf(twice), "P1008");
    assert.equal(n, 2);
  });
});

describe("dbErrorCodeOf (db.error{code})", () => {
  it("names database faults and leaves data answers and other errors out", () => {
    assert.equal(dbErrorCodeOf(err({ code: "P1001" })), "P1001");
    assert.equal(dbErrorCodeOf(err({ errorCode: "P2024" })), "P2024");
    assert.equal(dbErrorCodeOf(err({ code: "P2002" })), null);
    assert.equal(dbErrorCodeOf(err({ code: "P2025" })), null);
    assert.equal(dbErrorCodeOf(Object.assign(new Error("no engine"), { name: "PrismaClientInitializationError" })), "init");
    assert.equal(dbErrorCodeOf(Object.assign(new Error("x"), { name: "PrismaClientRustPanicError" })), "panic");
    assert.equal(dbErrorCodeOf(Object.assign(new Error("x"), { name: "PrismaClientUnknownRequestError" })), "unknown");
    assert.equal(dbErrorCodeOf(Object.assign(new Error("x"), { name: "PrismaClientValidationError" })), "validation");
    assert.equal(dbErrorCodeOf(new Error("x")), null);
    assert.equal(dbErrorCodeOf(null), null);
  });
});
