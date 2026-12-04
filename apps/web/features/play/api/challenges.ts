"use client";
// Challenge reads and writes (phase-09 plan §5.2, §5.4, §5.6, §7.1 CHL-1…5, §7.5). Keys from `qk` only
// (`qk.games.challenge(code)`, client-data-layer §3.3); paths from the endpoint registry (`endpoints.*` + fillPath()).
// Response schemas are passed with the literal `process.env.NODE_ENV === "production" ? undefined : Schema` at the call
// site (the plan's `devSchema()`): webpack folds the condition and drops the schema module from production chunks
// (lib/api/schema.ts explains why a `devSchema()` call would not), so zod never reaches the client bundle. Every other
// value comes from the zod-free `@repo/contracts/http/play-paths` (api.test.ts checks both rules).
//
// - Create (CHL-1) sends an `Idempotency-Key` kept in sessionStorage per option hash (`rc:idem:challenge:<hash>`), so
//   a double click or a reload replays the same link instead of making a second one; the key is forgotten on success
//   (New Link then makes a new link). Storage may be blocked (private mode): every access is inside try/catch and a
//   fresh key is still correct for that one request.
// - Accept (CHL-3) is naturally idempotent (a repeat by the accepter returns the same gameRef); on 200 the game route
//   is prefetched and replaced in. Decline (CHL-4) toasts and goes back to the hub. Cancel (CHL-5) is not optimistic
//   (it could race an accept): 409 `already_started` sends the creator to the game.
import { fillPath } from "@repo/contracts/http/endpoint";
import type {
  ChallengeAcceptData,
  ChallengeCreateData,
  ChallengeCreateInput,
  ChallengePublic,
} from "@repo/contracts/http/challenges";
import {
  ChallengeAcceptData as ChallengeAcceptSchema,
  ChallengeCreateData as ChallengeCreateSchema,
  ChallengePublic as ChallengePublicSchema,
} from "@repo/contracts/http/challenges";
import { CHALLENGE_CDN_MAX_AGE_SEC, challengeSharePath } from "@repo/contracts/http/play-paths";
import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { api } from "@/lib/api/client";
import { endpoints } from "@/lib/api/endpoints";
import { ApiError } from "@/lib/api/errors";
import { qk } from "@/lib/api/keys";

// ── Idempotency keys per option hash (shared with ./shares.ts) ─────────────────────────────────────────────────────
type KeyStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function sessionStore(): KeyStore | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/** JSON with sorted keys and undefined dropped: the same options always give the same slot. */
export function canonicalOptions(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalOptions).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalOptions(v)}`).join(",")}}`;
}

/**
 * Two independent 32-bit FNV-1a hashes (different offset bases) as 16 hex characters: synchronous, no BigInt (the web
 * targets ES2017), and a per-tab slot name only, never a security boundary.
 */
export function optionHash(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x050c5d1f;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ (b >>> 15), 0x2c1b3c6d) >>> 0;
  }
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}

function uuidV4(): string {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID();
  const b = new Uint8Array(16);
  c?.getRandomValues?.(b);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** The sessionStorage slot of a create request's key. */
export function idempotencySlot(kind: "challenge" | "share", options: unknown): string {
  return `rc:idem:${kind}:${optionHash(canonicalOptions(options))}`;
}

/** The stored key for these options, or a new UUID v4 stored for the next attempt. Never throws. */
export function optionIdempotencyKey(kind: "challenge" | "share", options: unknown, store: KeyStore | null = sessionStore()): string {
  const slot = idempotencySlot(kind, options);
  try {
    const existing = store?.getItem(slot);
    if (existing && UUID.test(existing)) return existing;
  } catch {
    // unreadable storage: a fresh key below
  }
  const key = uuidV4();
  try {
    store?.setItem(slot, key);
  } catch {
    // storage full or blocked: the key still works for this request
  }
  return key;
}

/** Forgets the key once the create succeeded, so the same options make a new resource next time. Never throws. */
export function forgetOptionIdempotencyKey(kind: "challenge" | "share", options: unknown, store: KeyStore | null = sessionStore()): void {
  try {
    store?.removeItem(idempotencySlot(kind, options));
  } catch {
    // storage unavailable: nothing was stored either
  }
}

// ── Requests ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const challengePath = (path: string, code: string) => fillPath(path, { code });

/** CHL-2: the public projection (CDN 10 s). */
export async function fetchChallenge(code: string, signal?: AbortSignal): Promise<ChallengePublic> {
  const schema = process.env.NODE_ENV === "production" ? undefined : ChallengePublicSchema;
  const { data } = await api(challengePath(endpoints.challenge, code), { schema, signal });
  return data as ChallengePublic;
}

/** CHL-1 with the given key; one silent retry on 409 `in_flight` (same key). */
export async function createChallengeRequest(body: ChallengeCreateInput, idempotencyKey: string): Promise<ChallengeCreateData> {
  const schema = process.env.NODE_ENV === "production" ? undefined : ChallengeCreateSchema;
  const send = () => api(endpoints.challenges, { method: "POST", body, idempotencyKey, schema });
  try {
    return (await send()).data as ChallengeCreateData;
  } catch (err) {
    if (!(err instanceof ApiError) || err.code !== "in_flight") throw err;
    await new Promise((resolve) => setTimeout(resolve, (err.retryAfterSec ?? 2) * 1000));
    return (await send()).data as ChallengeCreateData;
  }
}

/** CHL-3. A hedged request (lib/api/request-policy.ts "challenge-write": natural idempotency); `onHedge` when the second
 * attempt starts. */
export async function acceptChallengeRequest(
  code: string,
  init: { timeoutMs?: number; onHedge?: () => void; hedgeAfterMs?: number | null } = {},
): Promise<ChallengeAcceptData> {
  const schema = process.env.NODE_ENV === "production" ? undefined : ChallengeAcceptSchema;
  const { data } = await api(challengePath(endpoints.challengeAccept, code), { method: "POST", schema, ...init });
  return data as ChallengeAcceptData;
}

/**
 * Whether a failed accept is worth one more attempt: the request may never have reached the server or the answer was
 * lost (timeout, network) or the server could not finish (5xx). CHL-3 is naturally idempotent — the accepter's repeat
 * answers 200 with the same gameRef, a still-running first attempt holds the row lock so the repeat waits for it — so a
 * retry can never make a second game. 4xx answers (409/410/402/404) are decisions, never retried.
 */
export function acceptRetryable(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  if (err.code === "timeout" || err.code === "network") return true;
  return err.status >= 500 && err.status <= 599;
}

/**
 * CHL-3 with at most two attempts (fix-r2 F2: "Joining…" hung ~15 s, then "Couldn't accept"; fix-r3: the shared
 * lost-request policy). The request is hedged: no answer within the class's first-byte deadline (or a connection that
 * fails at once) starts the second attempt, and `onRetry` lets the page say "Still joining…". When the one attempt
 * that ran got a 5xx, the second attempt is sent then (no hedge on it). Never a third.
 */
export async function acceptWithRetry(
  code: string,
  onRetry: () => void = () => undefined,
  send: (init: { onHedge?: () => void; hedgeAfterMs?: number | null }) => Promise<ChallengeAcceptData> = (init) => acceptChallengeRequest(code, init),
): Promise<ChallengeAcceptData> {
  let hedged = false;
  try {
    return await send({
      onHedge: () => {
        hedged = true;
        onRetry();
      },
    });
  } catch (err) {
    if (hedged || !acceptRetryable(err)) throw err;
    onRetry();
    return send({ hedgeAfterMs: null });
  }
}

/** CHL-4 (204; a repeat is 204 too). */
export async function declineChallengeRequest(code: string): Promise<void> {
  await api(challengePath(endpoints.challengeDecline, code), { method: "POST" });
}

/** CHL-5 (204; cancelled again → 204). */
export async function cancelChallengeRequest(code: string): Promise<void> {
  await api(challengePath(endpoints.challenge, code), { method: "DELETE" });
}

/** The game a 409 `already_started` / `already_in_game` points at (`details.gameRef`), if any. */
export function conflictGameRef(err: unknown): string | null {
  if (!(err instanceof ApiError) || err.code !== "conflict") return null;
  const ref = err.details?.gameRef;
  return typeof ref === "string" && /^c[a-z0-9]{20,31}$/.test(ref) ? ref : null;
}

// ── Queries ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The creator's share page: stale after the CDN window; refetched on focus (the friend may have joined meanwhile). */
export function challengeQuery(code: string) {
  return queryOptions({
    queryKey: qk.games.challenge(code),
    queryFn: ({ signal }): Promise<ChallengePublic> => fetchChallenge(code, signal),
    staleTime: CHALLENGE_CDN_MAX_AGE_SEC * 1000,
    refetchOnWindowFocus: true,
    meta: { object: "your challenge link" },
  });
}

// ── Mutations ────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * CHL-1 from the hub's Friend tab, the share page's New Link and a shared position's Challenge a Friend. On success the
 * challenge is written into the cache the share page reads and (by default) the creator goes to `/play/friend/<code>`.
 * 402 goes to the paywall (global reaction) unless the host renders it inline; 429 is the host's countdown.
 */
export function useCreateChallenge(options: { navigate?: boolean; paywall?: "inline" } = {}) {
  const queryClient = useQueryClient();
  const router = useRouter();
  return useMutation({
    mutationFn: (body: ChallengeCreateInput) => createChallengeRequest(body, optionIdempotencyKey("challenge", body)),
    onSuccess: (data, body) => {
      forgetOptionIdempotencyKey("challenge", body);
      queryClient.setQueryData(qk.games.challenge(data.code), data.challenge);
      if (options.navigate ?? true) router.push(challengeSharePath(data.code));
    },
    meta: { object: "your challenge link", verb: "create", errorUi: "inline", ...(options.paywall ? { paywall: options.paywall } : {}) },
  });
}

/**
 * CHL-3: on 200 the game is prefetched and replaces the accept page; the share page's cached copy goes stale. One
 * automatic retry on a timeout / network error / 5xx (acceptWithRetry); `onRetry` is called when it starts.
 */
export function useAcceptChallenge(code: string, onRetry?: () => void) {
  const queryClient = useQueryClient();
  const router = useRouter();
  return useMutation({
    mutationFn: () => acceptWithRetry(code, onRetry),
    onSuccess: (data) => {
      void queryClient.invalidateQueries({ queryKey: qk.games.challenge(code), refetchType: "none" });
      void queryClient.invalidateQueries({ queryKey: qk.home(), refetchType: "none" });
      router.prefetch(`/game/${data.gameRef}`);
      router.replace(`/game/${data.gameRef}`);
    },
    meta: { object: "the challenge", verb: "accept", errorUi: "inline", errorCopy: "Couldn't accept. Try again." },
  });
}

/** CHL-4: "Challenge declined." and back to the hub. */
export function useDeclineChallenge(code: string) {
  const router = useRouter();
  return useMutation({
    mutationFn: () => declineChallengeRequest(code),
    onSuccess: () => {
      toast("Challenge declined.");
      router.push("/play");
    },
    meta: { object: "the challenge", verb: "decline", errorUi: "inline" },
  });
}

/**
 * CHL-5 from the share page. Not optimistic: an accept may win the race. 204 → the cached challenge reads `cancelled`;
 * 409 `already_started` → the creator goes to the game their friend just started.
 */
export function useCancelChallenge(code: string) {
  const queryClient = useQueryClient();
  const router = useRouter();
  return useMutation({
    mutationFn: () => cancelChallengeRequest(code),
    onSuccess: () => {
      queryClient.setQueryData<ChallengePublic>(qk.games.challenge(code), (c) => (c ? { ...c, status: "cancelled" } : c));
    },
    onError: (err) => {
      const ref = conflictGameRef(err);
      if (ref) router.push(`/game/${ref}`);
    },
    meta: { object: "your challenge link", verb: "cancel", errorUi: "inline" },
  });
}
