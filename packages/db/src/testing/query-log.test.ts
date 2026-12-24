// settledStatements (CI run 51608212906): a query event that arrives after the awaited call still counts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { settledStatements } from "./query-log";

describe("settledStatements", () => {
  it("waits for a late event, and for a stray extra one inside the quiet window", async () => {
    const log: string[] = [];
    setTimeout(() => log.push("SELECT 1"), 40);
    setTimeout(() => log.push("SELECT 2"), 50);
    assert.deepEqual(await settledStatements(() => log, 1, { quietMs: 30 }), ["SELECT 1", "SELECT 2"]);
  });

  it("returns at once-settled logs and gives up after the timeout when nothing comes", async () => {
    assert.deepEqual(await settledStatements(() => ["SELECT 1"], 1, { quietMs: 10 }), ["SELECT 1"]);
    const t0 = Date.now();
    assert.deepEqual(await settledStatements(() => [], 1, { timeoutMs: 60, quietMs: 10 }), []);
    assert.ok(Date.now() - t0 < 1_000);
  });
});
