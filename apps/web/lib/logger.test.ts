// Round 7 E: a deployed server's warn and error lines reach stdout/stderr (Vercel's runtime logs), names only; the
// browser stays quiet outside development. The module reads NODE_ENV and `window` at load, so each case loads a fresh
// copy with a query string.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

type Logger = typeof import("./logger").logger;
const saved = { env: process.env.NODE_ENV, warn: console.warn, error: console.error, log: console.log };
let n = 0;

async function load(nodeEnv: string, browser = false): Promise<{ logger: Logger; lines: string[] }> {
  const lines: string[] = [];
  (process.env as Record<string, string>).NODE_ENV = nodeEnv;
  const g = globalThis as { window?: unknown };
  if (browser) g.window = {};
  console.warn = (...a: unknown[]) => void lines.push(`warn ${a.map(String).join(" ")}`);
  console.error = (...a: unknown[]) => void lines.push(`error ${a.map(String).join(" ")}`);
  console.log = (...a: unknown[]) => void lines.push(`log ${a.map(String).join(" ")}`);
  const mod = (await import(`./logger.ts?case=${(n += 1)}`)) as typeof import("./logger");
  if (browser) delete g.window;
  return { logger: mod.logger, lines };
}

afterEach(() => {
  (process.env as Record<string, string | undefined>).NODE_ENV = saved.env;
  console.warn = saved.warn;
  console.error = saved.error;
  console.log = saved.log;
});

describe("logger → the server console in production", () => {
  it("warn and error lines are written (the engine failure line included); info is not", async () => {
    const { logger, lines } = await load("production");
    logger.warn("coach.engine_call_failed", { purpose: "whatif", reason: "not_configured", status: 401, ms: 1412 });
    logger.error("api", new Error("user text could be here"), { route: "coach.ask", status: 500 });
    logger.info("api", { route: "health.get", status: 200 });
    assert.deepEqual(lines, [
      "warn [purpose=whatif reason=not_configured status=401 ms=1412] coach.engine_call_failed",
      "error [route=coach.ask status=500] api (Error)",
    ]);
  });
  it("the browser console stays quiet in production", async () => {
    const { logger, lines } = await load("production", true);
    logger.warn("x", { a: 1 });
    logger.error("y");
    assert.deepEqual(lines, []);
  });
  it("test runs stay quiet", async () => {
    const { logger, lines } = await load("test");
    logger.warn("x");
    assert.deepEqual(lines, []);
  });
});

describe("logger → Sentry Logs attributes (fix-r27)", () => {
  it("keeps strings, numbers and booleans; drops null and undefined; undefined when nothing is left", async () => {
    const { logAttributes } = await import("./logger");
    assert.deepEqual(logAttributes({ route: "me.get", status: 200, code: null, durationMs: 12.5, dbMs: 0, hit: false, x: undefined }), {
      route: "me.get",
      status: 200,
      durationMs: 12.5,
      dbMs: 0,
      hit: false,
    });
    assert.equal(logAttributes({ code: null }), undefined);
    assert.equal(logAttributes(undefined), undefined);
  });
});

describe("keepAliveUntilSent (fix-r27)", () => {
  it("hands the flush to waitUntil on the server and never throws", async () => {
    const { keepAliveUntilSent } = await import("./logger");
    const tasks: Promise<unknown>[] = [];
    let timeout: number | undefined;
    keepAliveUntilSent({ flush: (t) => ((timeout = t), Promise.resolve(true)) }, (task) => void tasks.push(task));
    assert.equal(timeout, 2000);
    assert.equal(tasks.length, 1);
    await tasks[0];
    // A rejected flush is swallowed; a throwing flush or waitUntil does not escape.
    keepAliveUntilSent({ flush: () => Promise.reject(new Error("x")) }, (task) => void tasks.push(task));
    await tasks[1];
    keepAliveUntilSent({ flush: () => { throw new Error("x"); } }, undefined);
    keepAliveUntilSent({ flush: () => Promise.resolve(true) }, () => { throw new Error("y"); });
  });
  it("does nothing in the browser", async () => {
    const { keepAliveUntilSent } = await import("./logger");
    const g = globalThis as { window?: unknown };
    g.window = {};
    try {
      let called = 0;
      keepAliveUntilSent({ flush: () => ((called += 1), Promise.resolve(true)) }, () => undefined);
      assert.equal(called, 0);
    } finally {
      delete g.window;
    }
  });
});
