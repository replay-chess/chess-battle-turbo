// The coach's server-sent-events writer (phase-07 plan §7.3, D1, D19): the body of CO-3 / CO-4.
//
//   id: <n>             one per frame, from 0, +1 each
//   event: <name>       meta | status | sentence | annotation | retract | fallback | quota | done | error
//   data: <json>        one JSON object on one line
//
// plus a `: ping` comment every COACH_SSE_PING_MS (15 s) while the stream is open. No `retry:` field (the client is a
// fetch reader, never EventSource). Guarantees the writer enforces itself (the ordering rules of the frames are the
// pipeline's, checked in tests with `coachStreamProblems`):
//   - exactly one terminal frame (`done` or `error`), then the stream closes; nothing is written after it;
//   - after `stop()` (the client went away, or a Stop beacon) nothing is written, except one `done{stopped:true}`
//     when the connection is still open (the beacon path);
//   - outside production every frame is parsed with the contract's `CoachStreamEvent` first, so a malformed frame
//     fails the request in tests and on dev instead of reaching a client.
// The body is an uncompressed ReadableStream of bytes: Vercel flushes each enqueue (no `Content-Encoding`).
import { COACH_SSE_PING_MS, CoachStreamEvent, type CoachStreamEventName, type CoachStreamFrame } from "@repo/contracts/http/coach";

export type SseTimers = {
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (handle: unknown) => void;
};

const realTimers: SseTimers = {
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
};

export type SseWriterOptions = {
  pingMs?: number;
  timers?: SseTimers;
  /** Parse every frame with CoachStreamEvent (default: outside production). */
  validate?: boolean;
  /** Called once when the reader cancels the body (the client disconnected). */
  onCancel?: (reason: unknown) => void;
};

export type SseWriter = {
  readonly stream: ReadableStream<Uint8Array>;
  /** Writes one frame. False when nothing was written (closed, stopped, or after the terminal frame). */
  send<N extends CoachStreamEventName>(event: N, data: CoachStreamFrame<N>): boolean;
  /** No more frames from now on (a stop); `done{stopped:true}` may still close an open connection. */
  stop(): void;
  /** Closes the body (idempotent). */
  close(): void;
  readonly closed: boolean;
  readonly stopped: boolean;
  /** The terminal frame written, if any. */
  readonly terminal: "done" | "error" | null;
  /** Frames written so far (the next `id`). */
  readonly count: number;
};

const encoder = new TextEncoder();

/** One frame's bytes (exported for tests). */
export function frameBytes(id: number, event: string, data: unknown): Uint8Array {
  return encoder.encode(`id: ${id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export const PING_BYTES = encoder.encode(": ping\n\n");

export function createSseWriter(options: SseWriterOptions = {}): SseWriter {
  const timers = options.timers ?? realTimers;
  const pingMs = options.pingMs ?? COACH_SSE_PING_MS;
  const validate = options.validate ?? process.env.NODE_ENV !== "production";
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  let closed = false;
  let stopped = false;
  let terminal: "done" | "error" | null = null;
  let id = 0;
  let ping: unknown = null;

  const stopPing = () => {
    if (ping !== null) timers.clearInterval(ping);
    ping = null;
  };
  const enqueue = (bytes: Uint8Array): boolean => {
    if (closed || !controller) return false;
    try {
      controller.enqueue(bytes);
      return true;
    } catch {
      closed = true;
      stopPing();
      return false;
    }
  };
  const close = () => {
    if (closed) return;
    closed = true;
    stopPing();
    try {
      controller?.close();
    } catch {
      // Already closed or errored by the reader.
    }
  };

  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
      ping = timers.setInterval(() => {
        enqueue(PING_BYTES);
      }, pingMs);
    },
    cancel(reason) {
      closed = true;
      stopPing();
      options.onCancel?.(reason);
    },
  });

  return {
    stream,
    send(event, data) {
      if (closed || terminal) return false;
      if (stopped && !(event === "done" && (data as CoachStreamFrame<"done">).stopped)) return false;
      if (validate) {
        const parsed = CoachStreamEvent.safeParse({ event, data });
        if (!parsed.success) throw new Error(`sse frame ${event} does not match the contract: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`);
      }
      const ok = enqueue(frameBytes(id, event, data));
      if (!ok) return false;
      id += 1;
      if (event === "done" || event === "error") {
        terminal = event;
        close();
      }
      return true;
    },
    stop() {
      stopped = true;
    },
    close,
    get closed() {
      return closed;
    },
    get stopped() {
      return stopped;
    },
    get terminal() {
      return terminal;
    },
    get count() {
      return id;
    },
  };
}
