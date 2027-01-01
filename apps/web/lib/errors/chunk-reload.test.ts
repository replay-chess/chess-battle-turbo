// lib/errors/chunk-reload.ts (phase-11 plan §4 S17 "Not a 500"): one hard reload per path per minute for a
// ChunkLoadError, never after the update machine's own reload, never for other errors.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CHUNK_RELOAD_KEY } from "@/lib/pwa/update-machine";
import { CHUNK_PATH_GUARD_MS, CHUNK_PATH_KEY_PREFIX, shouldReloadForChunk } from "./chunk-reload";

function memory() {
  const m = new Map<string, string>();
  return { m, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}

const chunkError = Object.assign(new Error("Loading chunk 4654 failed."), { name: "ChunkLoadError" });
const T = 1_800_000_000_000;

describe("shouldReloadForChunk", () => {
  it("never while offline: the chunk failed for want of a connection, not a deploy (FIX-1)", () => {
    const s = memory();
    assert.equal(shouldReloadForChunk(chunkError, "/train/bank/session", s, T, false), false);
    assert.equal(s.getItem(`${CHUNK_PATH_KEY_PREFIX}/train/bank/session`), null, "nothing recorded, so a later online failure still reloads");
    assert.equal(shouldReloadForChunk(chunkError, "/train/bank/session", s, T, true), true);
  });

  it("reloads once for a ChunkLoadError and records both guards", () => {
    const s = memory();
    assert.equal(shouldReloadForChunk(chunkError, "/play", s, T), true);
    assert.equal(s.m.get(`${CHUNK_PATH_KEY_PREFIX}/play`), String(T));
    assert.equal(s.m.get(CHUNK_RELOAD_KEY), String(T));
    assert.equal(shouldReloadForChunk(chunkError, "/play", s, T + 5_000), false, "the second error within a minute shows the page");
  });

  it("never reloads for another error", () => {
    assert.equal(shouldReloadForChunk(new Error("boom"), "/play", memory(), T), false);
    assert.equal(shouldReloadForChunk(new Error("Loading CSS chunk app failed"), "/play", memory(), T), true);
  });

  it("never reloads for a chunk of Clerk's own UI (regression: clerk-chunk-reload)", () => {
    const clerk = Object.assign(new Error("Loading chunk 26 failed.\n(error: https://clerk.example.com/npm/@clerk/ui@1/dist/26.js)"), { name: "ChunkLoadError" });
    const s = memory();
    assert.equal(shouldReloadForChunk(clerk, "/home", s, T), false);
    assert.equal(s.m.size, 0, "no guard is spent on it");
  });

  it("does not reload right after the update machine did", () => {
    const s = memory();
    s.setItem(CHUNK_RELOAD_KEY, String(T - 10_000));
    assert.equal(shouldReloadForChunk(chunkError, "/home", s, T), false);
  });

  it("allows it again once the guards expire", () => {
    const s = memory();
    assert.equal(shouldReloadForChunk(chunkError, "/home", s, T), true);
    assert.equal(shouldReloadForChunk(chunkError, "/home", s, T + CHUNK_PATH_GUARD_MS + 1), true);
  });

  it("works without storage (and with a throwing one)", () => {
    assert.equal(shouldReloadForChunk(chunkError, "/x", null, T), true);
    const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } };
    assert.equal(shouldReloadForChunk(chunkError, "/x", broken, T), true);
  });
});
