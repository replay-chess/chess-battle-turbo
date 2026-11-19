/**
 * Server-Sent Events for k6 (phase-07 plan §7.3, §12.7). k6's http module returns a response once the server closes
 * it, so a coach stream is read whole and parsed here; the first frame's time is the response's time to first byte
 * (`timings.waiting`): CO-3 returns its headers with the stream and writes `meta` first (apps/web/lib/coach/
 * sse-writer.ts), so that byte is the `meta` frame.
 *
 * Wire format (one frame): `event: <name>\ndata: <json>\n\n`; a comment line `: ping` every 15 s
 * (COACH_SSE_PING_MS). Exactly one terminal frame: `done` or `error`.
 */

export type SseFrame = { event: string; data: unknown };
export type SseParse = { frames: SseFrame[]; comments: number; malformed: number };

/** Frame names of CO-3 / CO-4 (packages/contracts/src/http/coach.ts CoachStreamEvent). */
export const COACH_FRAME_EVENTS = ['meta', 'status', 'sentence', 'annotation', 'retract', 'fallback', 'quota', 'done', 'error'] as const;

export type CoachMeta = { threadRef: string; userMessageRef: string; coachMessageRef: string; model: 'llm' | 'stored' | 'template'; replay: boolean };
export type CoachDone = { verified: boolean; counted: boolean; truncated: boolean; stopped: boolean };
export type CoachStreamError = { code: string; retryable: boolean };

/** Parses a whole SSE body. Unknown fields are ignored (as EventSource does); a `data` that is not JSON is malformed. */
export function parseSse(body: string | null | undefined): SseParse {
  const out: SseParse = { frames: [], comments: 0, malformed: 0 };
  if (!body) return out;
  for (const block of body.replace(/\r\n?/g, '\n').split('\n\n')) {
    if (!block.trim()) continue;
    let event = 'message';
    const data: string[] = [];
    let isFrame = false;
    for (const line of block.split('\n')) {
      if (line.startsWith(':')) {
        out.comments += 1;
        continue;
      }
      const colon = line.indexOf(':');
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? '' : line.slice(colon + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'event') {
        event = value;
        isFrame = true;
      } else if (field === 'data') {
        data.push(value);
        isFrame = true;
      }
    }
    if (!isFrame) continue;
    try {
      out.frames.push({ event, data: data.length ? JSON.parse(data.join('\n')) : null });
    } catch {
      out.malformed += 1;
    }
  }
  return out;
}

export function frameOf<T = unknown>(frames: readonly SseFrame[], event: string): T | null {
  const f = frames.find((x) => x.event === event);
  return f ? (f.data as T) : null;
}

export function framesOf<T = unknown>(frames: readonly SseFrame[], event: string): T[] {
  return frames.filter((x) => x.event === event).map((x) => x.data as T);
}

/** The single terminal frame, or null when the stream was cut (or broke the one-terminal rule: `extra` > 0). */
export function terminalOf(frames: readonly SseFrame[]): { event: 'done' | 'error'; data: unknown; extra: number } | null {
  const terminals = frames.filter((x) => x.event === 'done' || x.event === 'error');
  const last = terminals[terminals.length - 1];
  if (!last || frames[frames.length - 1] !== last) return null;
  return { event: last.event as 'done' | 'error', data: last.data, extra: terminals.length - 1 };
}

/** Frames a well-formed coach stream may carry, in order: `meta` first, one terminal frame last. */
export function coachStreamProblems(parse: SseParse): string[] {
  const problems: string[] = [];
  const { frames } = parse;
  if (parse.malformed) problems.push(`${parse.malformed} malformed frame(s)`);
  if (!frames.length) return [...problems, 'no frames'];
  if (frames[0]!.event !== 'meta') problems.push(`first frame is ${frames[0]!.event}, not meta`);
  const unknown = frames.filter((f) => !(COACH_FRAME_EVENTS as readonly string[]).includes(f.event));
  if (unknown.length) problems.push(`unknown frame(s): ${unknown.map((f) => f.event).join(', ')}`);
  const t = terminalOf(frames);
  if (!t) problems.push('no terminal frame at the end');
  else if (t.extra) problems.push(`${t.extra + 1} terminal frames`);
  for (const s of framesOf<{ verified?: unknown }>(frames, 'sentence')) {
    if (s?.verified !== true) problems.push('a sentence frame without verified: true');
  }
  return problems;
}

/** A v4 UUID from Math.random (k6 has no crypto.randomUUID in every build); fine for clientIds of a load test. */
export function uuid(): string {
  const h = '0123456789abcdef';
  let s = '';
  for (let i = 0; i < 36; i++) {
    if (i === 8 || i === 13 || i === 18 || i === 23) s += '-';
    else if (i === 14) s += '4';
    else if (i === 19) s += h[(Math.random() * 4) | 8];
    else s += h[(Math.random() * 16) | 0];
  }
  return s;
}
