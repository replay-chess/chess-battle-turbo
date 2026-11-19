// The SSE writer (phase-07 plan §7.3, §12.1 sse-writer.test): frame format, ids increasing by one, the `: ping` timer,
// exactly one terminal frame and the close after it, nothing after a stop but `done{stopped:true}`, contract validation,
// and the reader's cancel reaching the pipeline. The client's own parser (lib/sse.ts) reads the bytes back.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CoachStreamEvent, coachStreamProblems, type CoachQuota } from "@repo/contracts/http/coach";
import { readSse } from "@/lib/sse";
import { createSseWriter, frameBytes, PING_BYTES, type SseTimers } from "./sse-writer";

const META = { threadRef: "cthread0000000000000000000", userMessageRef: "cuser00000000000000000000", coachMessageRef: "ccoach0000000000000000000", model: "llm", replay: false } as const;
const QUOTA: CoachQuota = { state: "ok", scope: null, period: "month", remainingToday: 27, remainingPeriod: 131, resetsAt: "2026-11-03T00:00:00.000Z", label: "ENGINE-CHECKED ANSWERS" };
const DONE = { verified: true, counted: true, truncated: false, stopped: false };

/** Manual timers: `tick()` fires every interval once. */
function manualTimers(): SseTimers & { tick(): void; active: number } {
  const fns = new Map<number, () => void>();
  let n = 0;
  return {
    setInterval: (fn) => {
      n += 1;
      fns.set(n, fn);
      return n;
    },
    clearInterval: (h) => {
      fns.delete(h as number);
    },
    tick() {
      for (const fn of fns.values()) fn();
    },
    get active() {
      return fns.size;
    },
  };
}

async function body(stream: ReadableStream<Uint8Array>): Promise<string> {
  return new Response(stream).text();
}

describe("frames", () => {
  it("id / event / data on three lines, a blank line after; ids from 0, +1 each", async () => {
    const w = createSseWriter({ timers: manualTimers() });
    assert.ok(w.send("meta", META));
    assert.ok(w.send("status", { phase: "thinking" }));
    assert.ok(w.send("sentence", { i: 0, text: "Rxf5 wins a whole piece.", verified: true, checks: [{ san: "Rxf5", source: "engine" }] }));
    assert.ok(w.send("quota", QUOTA));
    assert.ok(w.send("done", DONE));
    const text = await body(w.stream);
    const blocks = text.split("\n\n").filter(Boolean);
    assert.equal(blocks.length, 5);
    blocks.forEach((b, k) => {
      const [id, event, data, ...rest] = b.split("\n");
      assert.equal(id, `id: ${k}`);
      assert.match(event!, /^event: [a-z]+$/);
      assert.match(data!, /^data: \{.*\}$/);
      assert.deepEqual(rest, []);
    });
    assert.equal(new TextDecoder().decode(frameBytes(3, "done", DONE)), `id: 3\nevent: done\ndata: ${JSON.stringify(DONE)}\n\n`);
    assert.ok(!text.includes("retry:"));
  });

  it("the client parser reads every frame back and the order rules hold", async () => {
    const w = createSseWriter({ timers: manualTimers() });
    w.send("meta", META);
    w.send("status", { phase: "writing" });
    w.send("sentence", { i: 0, text: "One.", verified: true, checks: [] });
    w.send("retract", { fromIndex: 0, reason: "unverified" });
    w.send("sentence", { i: 0, text: "Two.", verified: true, checks: [] });
    w.send("annotation", { i: 0, arrows: [{ from: "f1", to: "f5", tone: "pv-1" }], squares: ["f5"], line: null });
    w.send("quota", QUOTA);
    w.send("done", DONE);
    const frames = [];
    for await (const m of readSse(new Response(w.stream))) frames.push(CoachStreamEvent.parse({ event: m.event, data: JSON.parse(m.data) }));
    assert.deepEqual(frames.map((f) => f.event), ["meta", "status", "sentence", "retract", "sentence", "annotation", "quota", "done"]);
    assert.deepEqual(coachStreamProblems(frames), []);
  });

  it("a `: ping` comment every interval while open; the timer stops at the terminal frame", async () => {
    const timers = manualTimers();
    const w = createSseWriter({ timers, pingMs: 15_000 });
    w.send("meta", META);
    timers.tick();
    timers.tick();
    assert.equal(timers.active, 1);
    w.send("error", { code: "upstream_error", retryable: true });
    assert.equal(timers.active, 0, "ping cleared");
    const text = await body(w.stream);
    assert.equal(text.split(new TextDecoder().decode(PING_BYTES)).length - 1, 2);
  });
});

describe("terminal frames, stop and close", () => {
  it("exactly one terminal frame: nothing is written after done or error, and the body closes", async () => {
    const w = createSseWriter({ timers: manualTimers() });
    w.send("meta", META);
    w.send("status", { phase: "thinking" });
    assert.ok(w.send("done", DONE));
    assert.equal(w.terminal, "done");
    assert.ok(w.closed);
    assert.equal(w.send("error", { code: "internal", retryable: true }), false);
    assert.equal(w.send("status", { phase: "writing" }), false);
    const text = await body(w.stream);
    assert.equal((text.match(/^event: (done|error)$/gm) ?? []).length, 1);
    assert.equal(w.count, 3);
  });

  it("after stop(): no frame but done{stopped:true} (the beacon path), then closed", async () => {
    const w = createSseWriter({ timers: manualTimers() });
    w.send("meta", META);
    w.send("status", { phase: "writing" });
    w.send("sentence", { i: 0, text: "One.", verified: true, checks: [] });
    w.stop();
    assert.equal(w.send("sentence", { i: 1, text: "Two.", verified: true, checks: [] }), false);
    assert.equal(w.send("quota", QUOTA), false);
    assert.equal(w.send("done", DONE), false, "a done that is not stopped is refused");
    assert.ok(w.send("done", { verified: true, counted: false, truncated: true, stopped: true }));
    const text = await body(w.stream);
    assert.deepEqual([...text.matchAll(/^event: (\w+)$/gm)].map((m) => m[1]), ["meta", "status", "sentence", "done"]);
  });

  it("the reader cancelling (client gone) reaches onCancel once; later sends write nothing", async () => {
    const cancels: unknown[] = [];
    const w = createSseWriter({ timers: manualTimers(), onCancel: (r) => cancels.push(r) });
    w.send("meta", META);
    const reader = w.stream.getReader();
    await reader.read();
    await reader.cancel("client gone");
    assert.deepEqual(cancels, ["client gone"]);
    assert.ok(w.closed);
    assert.equal(w.send("status", { phase: "writing" }), false);
  });

  it("outside production a frame that breaks the contract throws (never reaches a client)", () => {
    const w = createSseWriter({ timers: manualTimers(), validate: true });
    assert.throws(() => w.send("sentence", { i: 0, text: "", verified: true, checks: [] }), /does not match the contract/);
    assert.throws(() => w.send("sentence", { i: 0, text: "x", verified: false as never, checks: [] }), /does not match the contract/);
    assert.throws(() => w.send("done", { verified: true } as never), /does not match the contract/);
  });
});
