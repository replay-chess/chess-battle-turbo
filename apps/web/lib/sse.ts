// Server-sent events over a `fetch` Response (phase-07 plan §5.3, §7.3; CDL §5.8). The coach POSTs its question, so
// `EventSource` (GET only, auto-reconnect) is never used: `readSse()` reads the response body and yields one message per
// event. Line based, per the WHATWG event-stream grammar: LF, CRLF and lone CR all end a line (a CRLF split across two
// chunks is one line end), multi-line `data:` fields are joined with "\n", comments (`: ping`) are skipped, `id:` is
// kept for the following events, `retry:` is ignored, and an event with no data, or one cut off by the end of the
// stream, is never dispatched. Bytes are decoded with a streaming TextDecoder, so a multi-byte character split across
// chunks survives.
//
// Idle watchdog: every read must produce bytes within `idleMs` (default 25 s, longer than the server's 15 s ping).
// Any chunk, a ping comment included, restarts it; silence rejects with `SseIdleError`. The reader is cancelled in
// `finally`, so a consumer that stops iterating (Stop, unmount, a terminal frame), an idle timeout or a network error
// all release the connection. No zod and no React here: the coach validates frames itself (in development only).

/** One dispatched event. `event` defaults to "message"; `id` is the last `id:` seen (it persists across events). */
export type SseMessage = { event: string; data: string; id?: string };

/** The default idle watchdog: later than the coach server's 15 s `: ping` (COACH_SSE_IDLE_MS in the contract). */
export const SSE_IDLE_MS = 25_000;

/** No bytes for `idleMs`: the connection is treated as lost (the coach maps it to `stream_error`, code `idle`). */
export class SseIdleError extends Error {
  readonly idleMs: number;
  constructor(idleMs: number) {
    super(`sse_idle: no data for ${idleMs} ms`);
    this.name = "SseIdleError";
    this.idleMs = idleMs;
  }
}

/** The response has no body to read (a 204, or a body already consumed). */
export class SseBodyError extends Error {
  constructor() {
    super("sse_no_body");
    this.name = "SseBodyError";
  }
}

export function isSseIdleError(err: unknown): err is SseIdleError {
  return err instanceof SseIdleError;
}

/**
 * The incremental event-stream parser `readSse()` drives. `push()` takes decoded text and returns the events it
 * completed; `end()` is called once when the stream ends (a pending, unterminated event is discarded, per the spec).
 * Exposed for tests and for callers that already hold text.
 */
export class SseParser {
  private buf = "";
  private started = false;
  private event = "";
  private data: string[] = [];
  private lastId: string | undefined;
  /** Comment lines seen (`: ping`); a counter only, for tests and diagnostics. */
  comments = 0;

  push(text: string): SseMessage[] {
    if (!this.started && text.length > 0) {
      this.started = true;
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // a leading BOM is not part of the first field
    }
    this.buf += text;
    return this.drain(false);
  }

  end(): SseMessage[] {
    const out = this.drain(true);
    // Whatever is left is an unterminated line or an event without its blank line: never dispatched.
    this.buf = "";
    this.event = "";
    this.data = [];
    return out;
  }

  private drain(final: boolean): SseMessage[] {
    const out: SseMessage[] = [];
    let start = 0;
    const buf = this.buf;
    for (let i = 0; i < buf.length; i++) {
      const c = buf.charCodeAt(i);
      if (c !== 10 && c !== 13) continue;
      if (c === 13 && i === buf.length - 1 && !final) break; // a CR at the end of a chunk may be half of a CRLF
      const line = buf.slice(start, i);
      if (c === 13 && buf.charCodeAt(i + 1) === 10) i++;
      start = i + 1;
      const message = this.line(line);
      if (message) out.push(message);
    }
    this.buf = buf.slice(start);
    return out;
  }

  private line(line: string): SseMessage | null {
    if (line === "") {
      const event = this.event || "message";
      const data = this.data;
      this.event = "";
      this.data = [];
      if (data.length === 0) return null;
      const message: SseMessage = { event, data: data.join("\n") };
      if (this.lastId !== undefined) message.id = this.lastId;
      return message;
    }
    if (line.charCodeAt(0) === 58 /* ":" */) {
      this.comments++;
      return null;
    }
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? "" : line.slice(colon + 1);
    if (value.charCodeAt(0) === 32) value = value.slice(1);
    switch (field) {
      case "event":
        this.event = value;
        break;
      case "data":
        this.data.push(value);
        break;
      case "id":
        if (!value.includes("\u0000")) this.lastId = value;
        break;
      default:
        break; // `retry` and unknown fields are ignored
    }
    return null;
  }
}

export type ReadSseOptions = {
  /** Milliseconds without any bytes before `SseIdleError`. Default 25 000. */
  idleMs?: number;
};

type BodySource = { body: ReadableStream<Uint8Array> | null };

/**
 * Yields each event of an event-stream response. Throws `SseIdleError` after `idleMs` of silence, `SseBodyError`
 * without a body, and whatever the body stream throws (an abort, a dropped connection). Always cancels the reader.
 */
export async function* readSse(res: BodySource, options: ReadSseOptions = {}): AsyncGenerator<SseMessage, void, undefined> {
  const idleMs = options.idleMs ?? SSE_IDLE_MS;
  if (!res.body) throw new SseBodyError();
  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  const parser = new SseParser();
  try {
    for (;;) {
      const chunk = await readWithin(reader, idleMs);
      if (chunk.done) {
        yield* parser.push(decoder.decode());
        yield* parser.end();
        return;
      }
      yield* parser.push(decoder.decode(chunk.value, { stream: true }));
    }
  } finally {
    await reader.cancel().catch(() => {});
    try {
      reader.releaseLock();
    } catch {
      // Already released.
    }
  }
}

function readWithin(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  ms: number,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const idle = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SseIdleError(ms)), ms);
  });
  return Promise.race([reader.read(), idle]).finally(() => clearTimeout(timer));
}
