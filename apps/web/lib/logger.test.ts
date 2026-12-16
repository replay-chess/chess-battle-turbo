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
