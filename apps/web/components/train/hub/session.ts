// The pure half of W2 from the hub and the bank (useStartSession.ts): where a created session runs, and which
// `Idempotency-Key` a click sends (api §2.8: one UUID v4 per intent, reused by a repeated click with the same body only
// while the first click's request runs, so a double click returns the same session; fix-r5 F1: forgotten on any answer,
// so a click after a created or failed session is a new intent, never the replay of the earlier one).
import type { SessionPayload } from "@repo/contracts/http/train";

/** A repeated click within this window reuses the key (same body). */
export const IDEMPOTENCY_REUSE_MS = 10_000;

/** Where the runner for a created session lives: puzzle sessions run on /train/puzzles, the rest on the bank runner. */
export function runnerHref(payload: Pick<SessionPayload, "ref" | "kind">): string {
  const base = payload.kind === "puzzles" ? "/train/puzzles" : "/train/bank/session";
  return `${base}?s=${encodeURIComponent(payload.ref)}`;
}

export type KeyState = { key: string; body: string; at: number };

function newKey(): string {
  return globalThis.crypto.randomUUID();
}

/** The key to send: the previous one when the same body is sent again within the window (still in flight), else a fresh one. */
export function keyFor(prev: KeyState | null, body: string, nowMs: number, make: () => string = newKey): KeyState {
  if (prev && prev.body === body && nowMs - prev.at < IDEMPOTENCY_REUSE_MS) return prev;
  return { key: make(), body, at: nowMs };
}

/**
 * One click's create: the in-flight key of the same body (a double click) or a fresh one; one retry with a new key when
 * the server says the key met another body (`isReused`); the key is forgotten on any answer (fix-r5 F1).
 */
export async function sendWithIntentKey<T>(
  holder: { current: KeyState | null },
  body: string,
  send: (key: string) => Promise<T>,
  isReused: (err: unknown) => boolean,
  now: () => number = Date.now,
): Promise<T> {
  holder.current = keyFor(holder.current, body, now());
  try {
    return await send(holder.current.key);
  } catch (err) {
    if (!isReused(err)) throw err;
    holder.current = keyFor(null, body, now());
    return await send(holder.current.key);
  } finally {
    holder.current = null;
  }
}
