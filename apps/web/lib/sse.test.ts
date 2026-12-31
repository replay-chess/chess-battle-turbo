// readSse / SseParser (phase-07 plan §7.3, §12.1 `WEB/lib/sse.test.ts`): CRLF, a line split across chunks, multi-line
// data, comment pings resetting the idle watchdog, SseIdleError after 25 s (fake timers), the reader cancelled in
// `finally`. The byte streams are the coach server's real frame shapes (§7.3 examples).
import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import { readSse, SSE_IDLE_MS, SseBodyError, SseIdleError, SseParser, isSseIdleError, type SseMessage } from "./sse";

const enc = new TextEncoder();

/** A body whose chunks the test pushes by hand; records cancel() calls. */
function controlledBody() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const cancelled: unknown[] = [];
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    cancel(reason) {
      cancelled.push(reason ?? "cancel");
    },
  });
  return {
    body,
    cancelled,
    push: (text: string | Uint8Array) => controller.enqueue(typeof text === "string" ? enc.encode(text) : text),
    close: () => controller.close(),
    error: (e: unknown) => controller.error(e),
  };
}

/** A finished body made of the given chunks. */
function bodyOf(chunks: (string | Uint8Array)[]) {
  return new ReadableStream<Uint8Array>({
    start(c) {
      for (const chunk of chunks) c.enqueue(typeof chunk === "string" ? enc.encode(chunk) : chunk);
      c.close();
    },
  });
}

async function collect(body: ReadableStream<Uint8Array>, idleMs?: number): Promise<SseMessage[]> {
  const out: SseMessage[] = [];
  for await (const m of readSse({ body }, idleMs === undefined ? {} : { idleMs })) out.push(m);
  return out;
}

/** Lets the stream's promise chain settle (setImmediate is not faked). */
const settle = async (rounds = 5) => {
  for (let i = 0; i < rounds; i++) await new Promise<void>((r) => setImmediate(r));
};

const META =
  'id: 0\nevent: meta\ndata: {"threadRef":"cm3k9x2p10007slzpqa8hd4fe","userMessageRef":"cm3k9x2p10007slzpqa8hd4ff","coachMessageRef":"cm3k9x2p10007slzpqa8hd4fg","model":"llm","replay":false}\n\n';
const SENTENCE =
  'id: 2\nevent: sentence\ndata: {"i":0,"text":"Nd5 gives a knight away: Black takes it with the knight from f6.","verified":true,"checks":[{"san":"Nd5","source":"whatif"}]}\n\n';

describe("SseParser", () => {
  it("parses the §7.3 frames with ids and event names", () => {
    const p = new SseParser();
    const out = p.push(META + SENTENCE);
    assert.deepEqual(
      out.map((m) => [m.id, m.event]),
      [
        ["0", "meta"],
        ["2", "sentence"],
      ],
    );
    assert.equal(JSON.parse(out[1]!.data).text, "Nd5 gives a knight away: Black takes it with the knight from f6.");
  });

  it("CRLF and lone CR end lines; a CRLF split across two pushes is one line end", () => {
    const p = new SseParser();
    assert.deepEqual(p.push("event: status\r\ndata: a\r"), []);
    // The CR above may be half of a CRLF: the parser waits for the next byte before ending the line.
    assert.deepEqual(p.push("\n\r\n"), [{ event: "status", data: "a" }]);
    assert.deepEqual(p.push("data: b\r\rdata: c\n\n"), [{ event: "message", data: "b" }, { event: "message", data: "c" }]);
  });

  it("joins multi-line data with LF and keeps a data field without a space or a colon", () => {
    const p = new SseParser();
    assert.deepEqual(p.push("data: first\ndata:second\ndata\ndata:  two spaces\n\n"), [
      { event: "message", data: "first\nsecond\n\n two spaces" },
    ]);
  });

  it("comments count but never dispatch; an event without data is dropped; id persists; retry is ignored", () => {
    const p = new SseParser();
    assert.deepEqual(p.push(": ping\n\n: ping\n\nevent: status\nretry: 10\n\nid: 7\ndata: x\n\ndata: y\n\n"), [
      { event: "message", data: "x", id: "7" },
      { event: "message", data: "y", id: "7" },
    ]);
    assert.equal(p.comments, 2);
  });

  it("an unterminated event at the end of the stream is discarded", () => {
    const p = new SseParser();
    assert.deepEqual(p.push("event: done\ndata: {}"), []);
    assert.deepEqual(p.end(), []);
    const q = new SseParser();
    assert.deepEqual(q.push("data: z\n"), []);
    assert.deepEqual(q.end(), [], "no blank line: not dispatched");
  });

  it("drops a leading BOM", () => {
    assert.deepEqual(new SseParser().push("\uFEFFdata: a\n\n"), [{ event: "message", data: "a" }]);
  });
});

describe("readSse", () => {
  afterEach(() => mock.timers.reset());

  it("a line and a JSON value split across chunks, and a UTF-8 character split across byte chunks", async () => {
    const bytes = enc.encode(SENTENCE.replace("Nd5 gives", "18…Bg3 → Nd5 gives"));
    const at = bytes.indexOf(0xe2); // the first byte of "…" (3 bytes)
    const chunks = [META.slice(0, 17), META.slice(17, 60), META.slice(60), bytes.slice(0, at + 1), bytes.slice(at + 1, at + 2), bytes.slice(at + 2)];
    const out = await collect(bodyOf(chunks));
    assert.equal(out.length, 2);
    assert.equal(JSON.parse(out[0]!.data).model, "llm");
    assert.match(JSON.parse(out[1]!.data).text, /^18…Bg3 → Nd5 gives/);
  });

  it("CRLF framing from a proxy", async () => {
    const out = await collect(bodyOf([META.replace(/\n/g, "\r\n"), SENTENCE.replace(/\n/g, "\r\n")]));
    assert.deepEqual(out.map((m) => m.event), ["meta", "sentence"]);
  });

  it("no body → SseBodyError", async () => {
    await assert.rejects(async () => {
      for await (const _ of readSse({ body: null })) void _;
    }, SseBodyError);
  });

  it("SseIdleError after 25 s of silence (fake timers), and the reader is cancelled", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const src = controlledBody();
    const seen: SseMessage[] = [];
    let failure: unknown;
    const run = (async () => {
      try {
        for await (const m of readSse({ body: src.body })) seen.push(m);
      } catch (e) {
        failure = e;
      }
    })();
    src.push(META);
    await settle();
    assert.equal(seen.length, 1);
    mock.timers.tick(SSE_IDLE_MS - 1);
    await settle();
    assert.equal(failure, undefined, "not yet at 24.999 s");
    mock.timers.tick(1);
    await run;
    assert.ok(isSseIdleError(failure), String(failure));
    assert.equal((failure as SseIdleError).idleMs, 25_000);
    assert.equal(src.cancelled.length, 1, "reader cancelled in finally");
  });

  it("a `: ping` comment restarts the watchdog", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const src = controlledBody();
    let failure: unknown;
    const seen: string[] = [];
    const run = (async () => {
      try {
        for await (const m of readSse({ body: src.body })) seen.push(m.event);
      } catch (e) {
        failure = e;
      }
    })();
    src.push(META);
    await settle();
    // Pings every 15 s for a minute: never idle, never dispatched.
    for (let t = 0; t < 4; t++) {
      mock.timers.tick(15_000);
      await settle();
      src.push(": ping\n\n");
      await settle();
    }
    assert.equal(failure, undefined);
    src.push(SENTENCE);
    await settle();
    mock.timers.tick(24_000);
    await settle();
    assert.equal(failure, undefined);
    src.push('event: done\ndata: {"verified":true,"counted":true,"truncated":false,"stopped":false}\n\n');
    src.close();
    await run;
    assert.equal(failure, undefined);
    assert.deepEqual(seen, ["meta", "sentence", "done"]);
  });

  it("a custom idleMs", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const src = controlledBody();
    const run = collect(src.body, 500);
    await settle();
    mock.timers.tick(500);
    await assert.rejects(run, SseIdleError);
  });

  it("a consumer that stops early (a terminal frame, Stop) cancels the reader", async () => {
    const src = controlledBody();
    src.push(META + SENTENCE);
    for await (const m of readSse({ body: src.body })) {
      if (m.event === "meta") break;
    }
    assert.equal(src.cancelled.length, 1);
  });

  it("a network error mid-stream propagates after the events already read, and the reader is released", async () => {
    const src = controlledBody();
    const seen: string[] = [];
    const run = (async () => {
      for await (const m of readSse({ body: src.body })) seen.push(m.event);
    })();
    src.push(META);
    await settle();
    src.error(new TypeError("network error"));
    await assert.rejects(run, TypeError);
    assert.deepEqual(seen, ["meta"]);
    assert.equal(src.body.locked, false, "lock released in finally");
  });

  it("a stream that ends normally releases its lock", async () => {
    const body = bodyOf([META]);
    const out = await collect(body);
    assert.equal(out.length, 1);
    assert.equal(body.locked, false);
  });
});
