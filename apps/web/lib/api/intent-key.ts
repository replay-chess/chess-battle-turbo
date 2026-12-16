// One Idempotency-Key per user INTENT (fix-r5 F1, staging 2026-12-16 N1: "Play the Bot" with the same settings in the
// same tab returned the FINISHED game, because the key lived in sessionStorage per settings hash for 60 s after the
// game was created, and the server replayed the stored 201).
//
// A key identifies one press, never a settings combination:
//   - beginIntent(slot) mints a fresh UUID v4 and records it in sessionStorage as IN FLIGHT. The slot is reused only
//     while that request is still running (a double press, or a reload of the page during the request, resends the
//     same key and the server answers 409 in_flight / the one result instead of creating twice), and never for longer
//     than the server's in-flight window (lib/api/idempotency.ts IDEMPOTENCY_IN_FLIGHT_MS).
//   - endIntent(slot, key) forgets it on ANY terminal answer (success or error). The automatic retries of one press
//     (createBotGameRequest's 409 in_flight re-send, api()'s hedge) run inside the press and keep the key.
//   - withIntent(slot, run) is the pair around one request.
// Storage may be blocked (private mode, sandboxed frames): every access is inside try/catch, and a fresh key is still
// correct for that one press.

/** How long an in-flight record may be reused (the server's in-flight window; a longer request is abandoned there). */
export const INTENT_IN_FLIGHT_MS = 60_000;

export type IntentStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

type Record_ = { key: string; at: number };

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** The tab's sessionStorage, or null (server render, blocked storage). Never throws. */
export function intentStore(): IntentStore | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/** A UUID v4 (crypto.randomUUID where present, else getRandomValues). */
export function newIntentKey(): string {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID();
  const b = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function read(slot: string, store: IntentStore | null): Record_ | null {
  try {
    const raw = store?.getItem(slot);
    if (!raw) return null;
    const saved = JSON.parse(raw) as { key?: unknown; at?: unknown };
    if (typeof saved.key === "string" && UUID_V4.test(saved.key) && typeof saved.at === "number") return { key: saved.key, at: saved.at };
  } catch {
    // unreadable or an old-format value (a bare key from before fix-r5): treated as absent
  }
  return null;
}

/**
 * The key for one press: the slot's IN-FLIGHT key when a request of this slot is still running (younger than the
 * in-flight window), else a fresh UUID v4 recorded as in flight. Never throws.
 */
export function beginIntent(slot: string, now: number = Date.now(), store: IntentStore | null = intentStore()): string {
  const running = read(slot, store);
  if (running && now - running.at >= 0 && now - running.at < INTENT_IN_FLIGHT_MS) return running.key;
  const key = newIntentKey();
  try {
    store?.setItem(slot, JSON.stringify({ key, at: now }));
  } catch {
    // storage full or blocked: the key still works for this press
  }
  return key;
}

/** Forgets the slot's key once its request has a terminal answer (only when it is still this key). Never throws. */
export function endIntent(slot: string, key: string, store: IntentStore | null = intentStore()): void {
  try {
    const running = read(slot, store);
    if (!running || running.key === key) store?.removeItem(slot);
  } catch {
    // storage unavailable: nothing was stored either
  }
}

/** Runs one press's request with its key and forgets the key on any terminal answer. */
export async function withIntent<T>(
  slot: string,
  run: (key: string) => Promise<T>,
  opts: { now?: number; store?: IntentStore | null } = {},
): Promise<T> {
  const store = opts.store === undefined ? intentStore() : opts.store;
  const key = beginIntent(slot, opts.now ?? Date.now(), store);
  try {
    return await run(key);
  } finally {
    endIntent(slot, key, store);
  }
}
