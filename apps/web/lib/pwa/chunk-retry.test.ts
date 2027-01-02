// regression: webkit-chunk-abort-on-reload (CI 43409659970: "ChunkLoadError: Loading chunk 4654 failed" on the
// review's `?m=2` reload). A failed chunk load is retried at 0.5 / 1.5 / 3 s before it is reported; other errors are not.
import assert from "node:assert/strict";
import { describe, it, test } from "node:test";
import { CHUNK_RETRY_DELAYS_MS, CHUNK_SCRIPT_GUARD, installChunkRetry, isChunkLoadError, isOwnChunkLoadError, retryingChunkLoader, retryUrl } from "./chunk-retry";

const chunkError = (id: number) => Object.assign(new Error(`Loading chunk ${id} failed.\n(error: http://x/_next/static/chunks/${id}.js)`), { name: "ChunkLoadError" });

describe("chunk retry", () => {
  it("recognises webpack's JS and CSS chunk errors only", () => {
    assert.equal(isChunkLoadError(chunkError(4654)), true);
    assert.equal(isChunkLoadError(new Error("Loading CSS chunk 12 failed.\n(/x.css)")), true);
    assert.equal(isChunkLoadError(new TypeError("x is not a function")), false);
    assert.equal(isChunkLoadError(null), false);
  });

  it("a third-party bundle's chunk error is not this build's (regression: webkit-clerk-chunk-reload)", () => {
    const url = "https://example.clerk.accounts.dev/npm/@clerk/ui@1.48.0/dist/framework_ui_baa7a3_1.48.0.js";
    const clerk = Object.assign(new Error(`Loading chunk 26 failed.\n(error: ${url})`), { name: "ChunkLoadError", type: "error" });
    assert.equal(isChunkLoadError(clerk), true);
    assert.equal(isOwnChunkLoadError(clerk), false, "the URL in the message");
    assert.equal(isOwnChunkLoadError(Object.assign(new Error("Loading chunk 26 failed."), { name: "ChunkLoadError", request: url })), false, "the URL in `request`");
    assert.equal(isOwnChunkLoadError(chunkError(4654)), true);
    assert.equal(isOwnChunkLoadError(new Error("Loading CSS chunk 12 failed.\n(/_next/static/css/x.css)")), true);
    assert.equal(isOwnChunkLoadError(Object.assign(new Error("Loading chunk 7 failed."), { name: "ChunkLoadError" })), true, "no URL: ours");
    assert.equal(isOwnChunkLoadError(new TypeError("x is not a function")), false);
  });

  it("a load that fails twice and then works resolves, after the first two delays", async () => {
    const waits: number[] = [];
    let calls = 0;
    const load = retryingChunkLoader(async (id) => {
      calls++;
      if (calls < 3) throw chunkError(Number(id));
      return "ok";
    }, CHUNK_RETRY_DELAYS_MS, async (ms) => waits.push(ms));
    assert.equal(await load(7153), "ok");
    assert.equal(calls, 3);
    assert.deepEqual(waits, [500, 1_500]);
  });

  it("a chunk that stays gone fails after every delay, with the last error", async () => {
    const waits: number[] = [];
    let calls = 0;
    const load = retryingChunkLoader(async (id) => {
      calls++;
      throw chunkError(Number(id));
    }, CHUNK_RETRY_DELAYS_MS, async (ms) => waits.push(ms));
    await assert.rejects(load(264), (e: unknown) => isChunkLoadError(e));
    assert.equal(calls, CHUNK_RETRY_DELAYS_MS.length + 1);
    assert.deepEqual(waits, [...CHUNK_RETRY_DELAYS_MS]);
  });

  it("any other error is not retried", async () => {
    let calls = 0;
    const load = retryingChunkLoader(async () => {
      calls++;
      throw new TypeError("boom");
    }, CHUNK_RETRY_DELAYS_MS, async () => undefined);
    await assert.rejects(load(1), TypeError);
    assert.equal(calls, 1);
  });

  // regression: webkit-route-chunk-dead-tag (CI 43653740138): webpack waited 120 s on a server-rendered chunk <script>
  // that had already failed. The inline guard removes such a tag unless a loader is attached to it.
  it("the inline guard removes a failed chunk <script> no loader waits on, and nothing else", () => {
    type Listener = (e: { target: unknown }) => void;
    const listeners: { type: string; fn: Listener; capture: unknown }[] = [];
    new Function("addEventListener", CHUNK_SCRIPT_GUARD)((type: string, fn: Listener, capture: unknown) => listeners.push({ type, fn, capture }));
    assert.equal(listeners.length, 1);
    assert.equal(listeners[0]!.type, "error");
    assert.equal(listeners[0]!.capture, true, "capture: an element's load error does not bubble to window");
    const removed: string[] = [];
    const el = (tagName: string, src: string, onerror: unknown = null) => {
      const node = { tagName, src, onerror, parentNode: { removeChild: () => removed.push(src) } };
      return node;
    };
    const fire = (target: unknown) => listeners[0]!.fn({ target });
    fire(el("SCRIPT", "http://localhost:3000/_next/static/chunks/app/(app)/layout-15ae7ff7d7e4f708.js"));
    fire(el("SCRIPT", "http://localhost:3000/_next/static/chunks/2563-abc.js", () => undefined)); // webpack is attached
    fire(el("SCRIPT", "https://cdn.example/npm/@clerk/clerk-js@5/dist/clerk.browser.js"));
    fire(el("LINK", "http://localhost:3000/_next/static/chunks/x.css"));
    fire(el("IMG", "http://localhost:3000/_next/static/chunks/x.png"));
    fire({ tagName: "SCRIPT", src: "http://localhost:3000/_next/static/chunks/1.js", onerror: null, parentNode: null });
    fire(null);
    assert.deepEqual(removed, ["http://localhost:3000/_next/static/chunks/app/(app)/layout-15ae7ff7d7e4f708.js"]);
  });

  it("outside the browser bundle there is nothing to wrap", () => {
    assert.equal(installChunkRetry(), false);
  });
});

// fix-r14 item 1: offline, a failed chunk waits for the connection instead of running out of retries.
test("a chunk that fails while offline is asked for again when the browser is back online, retries untouched", async () => {
  let online = false;
  let wake: () => void = () => undefined;
  let calls = 0;
  const load = async () => {
    calls++;
    if (!online) throw Object.assign(new Error("Loading chunk 77 failed."), { name: "ChunkLoadError" });
    return "chunk";
  };
  const waits: number[] = [];
  const wrapped = retryingChunkLoader(load, [10], async (ms) => void waits.push(ms), {
    online: () => online,
    whenOnline: () => new Promise<void>((r) => (wake = r)),
  });
  const p = wrapped(77);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls, 1, "not hammered while offline");
  online = true;
  wake();
  assert.equal(await p, "chunk");
  assert.deepEqual(waits, [], "the offline wait used no retry");
});

// fix-r21 B (webkit-iphone): WebKit never asks the network again for a script URL that failed in the document, so each
// retry loads the chunk under a fresh URL.
test("each retry is told its try number; the retry URL carries ?rc-retry=<n>", async () => {
  const attempts: [string | number, number][] = [];
  let calls = 0;
  const load = retryingChunkLoader(
    async () => {
      calls += 1;
      if (calls < 3) throw Object.assign(new Error("Loading chunk 27335 failed."), { name: "ChunkLoadError" });
      return "ok";
    },
    [1, 1, 1],
    async () => {},
    undefined,
    (id, n) => attempts.push([id, n]),
  );
  assert.equal(await load(27335), "ok");
  assert.deepEqual(attempts, [
    [27335, 0],
    [27335, 1],
    [27335, 2],
  ]);
  assert.equal(retryUrl("static/chunks/27335.9cc4.js", 0), "static/chunks/27335.9cc4.js", "the first load is untouched");
  assert.equal(retryUrl("static/chunks/27335.9cc4.js", 2), "static/chunks/27335.9cc4.js?rc-retry=2");
  assert.equal(retryUrl("static/chunks/a.js?dpl=x", 1), "static/chunks/a.js?dpl=x&rc-retry=1");
});
