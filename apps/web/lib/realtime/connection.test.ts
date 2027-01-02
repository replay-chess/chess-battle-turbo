// The socket is built after socket.io-client loads on the first hold (phase-04 plan §9.6; FIX-1): handlers registered
// before that are attached when it is built, and nothing is loaded or connected without a hold.
import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import { loadSocketIo, REFUSED_RETRY_EVERY_MS, RealtimeConnection } from "./connection";

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("RealtimeConnection lazy socket.io", () => {
  it("regression: socket-io-eager (FIX-1): on() before a hold builds nothing; the first hold loads, builds and attaches", async () => {
    const conn = new RealtimeConnection({ url: "http://127.0.0.1:9", buildId: "test", fetchToken: async () => null });
    const seen: unknown[] = [];
    conn.on<{ n: number }>("import:progress", (p) => seen.push(p));
    type Sock = { listeners(e: string): unknown[] };
    const socket = () => (conn as unknown as { socket: Sock | null }).socket;
    assert.equal(socket(), null, "no socket without a hold");
    assert.equal(conn.getState(), "idle");
    const release = conn.acquire("user");
    assert.equal(conn.getState(), "connecting");
    await loadSocketIo();
    await tick();
    const built = socket();
    assert.ok(built, "built after the load");
    assert.equal(built.listeners("import:progress").length, 1, "the early handler is attached");
    const off = conn.on("games:changed", () => {});
    assert.equal(built.listeners("games:changed").length, 1);
    off();
    assert.equal(built.listeners("games:changed").length, 0);
    release();
    conn.destroy();
    assert.equal(conn.getState(), "idle");
  });
});

describe("RealtimeConnection browser online/offline", () => {
  it("regression: online-without-disconnect (P9 WP-E): offline then online while the socket stayed connected goes back to live", async () => {
    const g = globalThis as unknown as { window?: EventTarget; document?: EventTarget };
    const hadWindow = "window" in g;
    const hadDocument = "document" in g;
    g.window = new EventTarget();
    g.document = new EventTarget();
    const conn = new RealtimeConnection({ url: "http://127.0.0.1:9", buildId: "test", fetchToken: async () => null });
    try {
      const release = conn.acquire("queue");
      await loadSocketIo();
      await tick();
      const built = (conn as unknown as { socket: { connected: boolean } | null }).socket;
      assert.ok(built, "built after the load");
      built.connected = true; // the socket never dropped: no "connect" event will come
      g.window.dispatchEvent(new Event("offline"));
      assert.equal(conn.getState(), "offline");
      g.window.dispatchEvent(new Event("online"));
      assert.equal(conn.getState(), "live");
      release();
    } finally {
      conn.destroy();
      if (!hadWindow) delete g.window;
      if (!hadDocument) delete g.document;
    }
  });
});

describe("RealtimeConnection refused handshake", () => {
  it("regression: refused-never-retried (P10 settings-sync): after `rate_limited` the page connects again by itself, and stops once nothing holds the socket", async () => {
    const conn = new RealtimeConnection({ url: "http://127.0.0.1:9", buildId: "test", fetchToken: async () => null });
    try {
      const release = conn.acquire("user");
      await loadSocketIo();
      await tick();
      const built = (conn as unknown as { socket: { connect(): unknown; disconnect(): unknown; listeners(e: string): ((err: Error) => void)[] } | null }).socket;
      assert.ok(built, "built after the load");
      built.disconnect();
      let active = false;
      let connects = 0;
      Object.defineProperty(built, "active", { get: () => active });
      built.connect = () => ((active = true), connects++);
      // What socket.io-client does when the server answers CONNECT_ERROR: the socket turns inactive, then the event.
      const refuse = () => {
        active = false;
        for (const fn of built.listeners("connect_error")) fn(new Error("rate_limited"));
      };
      mock.timers.enable({ apis: ["setTimeout"] });
      refuse();
      assert.equal(conn.getState(), "reconnecting");
      assert.equal(connects, 0, "not at once");
      mock.timers.tick(REFUSED_RETRY_EVERY_MS + 1_000);
      assert.equal(connects, 1, "tried again");
      refuse();
      mock.timers.tick(REFUSED_RETRY_EVERY_MS + 1_000);
      assert.equal(connects, 2, "and again after another refusal");
      refuse();
      release();
      mock.timers.tick(REFUSED_RETRY_EVERY_MS + 1_000);
      assert.equal(connects, 2, "nothing holds the socket any more");
    } finally {
      mock.timers.reset();
      conn.destroy();
    }
  });
});
