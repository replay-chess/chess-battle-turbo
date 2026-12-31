// The socket logger forwards info/warn/error entries to `onLog` (Sentry Logs) and keeps debug on stdout only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createLogger } from "../src/obs/logger";

function capture(level?: "debug" | "info" | "warn" | "error") {
  const seen: Array<[string, string, unknown]> = [];
  const log = createLogger({
    ...(level ? { level } : {}),
    base: { svc: "ws", env: "test" },
    onLog: (lvl, message, fields) => seen.push([lvl, message, fields]),
  });
  return { log, seen };
}

test("info, warn and error are forwarded with the base fields; debug is not", () => {
  const { log, seen } = capture("debug");
  const out = console.log, err = console.error;
  console.log = () => {};
  console.error = () => {};
  try {
    log.debug("d", { game: "g1" });
    log.info("i", { game: "g1", ply: 3 });
    log.warn("w");
    log.error("e", { op: "persist" }, new Error("boom"));
  } finally {
    console.log = out;
    console.error = err;
  }
  assert.deepEqual(seen, [
    ["info", "i", { svc: "ws", env: "test", game: "g1", ply: 3 }],
    ["warn", "w", { svc: "ws", env: "test" }],
    ["error", "e", { svc: "ws", env: "test", op: "persist" }],
  ]);
});

test("entries below the configured level are not forwarded", () => {
  const { log, seen } = capture("warn");
  const out = console.log, err = console.error;
  console.log = () => {};
  console.error = () => {};
  try {
    log.info("i");
    log.warn("w");
  } finally {
    console.log = out;
    console.error = err;
  }
  assert.deepEqual(seen.map((s) => s[0]), ["warn"]);
});

test("a throwing forwarder never breaks the caller", () => {
  const log = createLogger({ onLog: () => { throw new Error("sentry down"); } });
  const out = console.log;
  console.log = () => {};
  try {
    assert.doesNotThrow(() => log.info("still fine"));
  } finally {
    console.log = out;
  }
});
