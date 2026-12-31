"use client";
// Game mutations (phase-02 plan §5.3.1, §5.3.3, §5.4).
//
// useCreateBotGame(): POST /api/games with ONE Idempotency-Key per press (lib/api/intent-key.ts; fix-r5 F1, staging
//   2026-12-16 N1: the key used to live 60 s per settings hash after the game was made, so Play the Bot pressed again
//   with the same settings reopened the FINISHED game). The press's key is recorded in sessionStorage under
//   `rc:idem:bot:<sha1(canonical body)>` only while its request runs (a double press or a reload during it resends the
//   same key) and is forgotten on any answer. 409 in_flight → one silent retry after retryAfterSec (same key).
//   402 goes to /pricing through the QueryProvider; 422 and 400 are for the entry page to show inline.
// useCompleteBotGame(): POST /api/games/[ref]/complete with retries at 1 s, 4 s and 15 s on network errors and 5xx
//   (409/422 are final). The pending-complete queue (WEB/features/game/local/pendingCompletes.ts, WP-H) calls
//   completeBotGameRequest() directly. 422 illegal_moves → "This game couldn't be saved." + a Sentry message.
// useCancelLegacyChallenge(): the legacy POST /api/chess/cancel-game (until P9's /api/challenges), then /play.
import type { CompleteBody, CompleteResponse, GameCreateInput, GameCreateResponse, GameSnapshot } from "@repo/contracts/http/games";
import { CompleteResponse as CompleteResponseSchema, GameCreateResponse as GameCreateResponseSchema } from "@repo/contracts/http/games";
import { withSentry } from "@/lib/sentry/lazy";
import { withIntent, type IntentStore } from "../intent-key";
import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { api } from "../client";
import { endpoints } from "../endpoints";
import { ApiError } from "../errors";
import { qk } from "../keys";
import { gamePath } from "../queries/games";

const IDEM_PREFIX = "rc:idem:bot:";
/** Delays between complete retries (network errors and 5xx only). */
export const COMPLETE_RETRY_DELAYS_MS = [1_000, 4_000, 15_000] as const;
export const COMPLETE_SAVE_FAILED_TEXT = "This game couldn't be saved.";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** JSON with sorted keys (the same body always gives the same storage slot). */
export function canonicalBody(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalBody).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalBody(v)}`).join(",")}}`;
}

async function sha1Hex(text: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    const digest = await subtle.digest("SHA-1", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  }
  // No SubtleCrypto (insecure origin): a 32-bit FNV-1a is enough for a per-tab slot name.
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** The sessionStorage slot of a create press for this body (`rc:idem:bot:<sha1>`; it holds the key while in flight). */
export async function botIntentSlot(body: unknown): Promise<string> {
  return IDEM_PREFIX + (await sha1Hex(canonicalBody(body)));
}

/** One press: POST /api/games with a fresh key (reused only by this press's own retry, or a press while it runs). */
export async function createBotGameOnce(body: GameCreateInput, opts: { store?: IntentStore | null; now?: number } = {}): Promise<GameSnapshot> {
  return withIntent(await botIntentSlot(body), (key) => createBotGameRequest(body, key), opts);
}

/** POST /api/games once, plus one silent retry on 409 in_flight (same key). */
export async function createBotGameRequest(body: GameCreateInput, key: string): Promise<GameSnapshot> {
  const schema = process.env.NODE_ENV === "production" ? undefined : GameCreateResponseSchema;
  const send = () => api(endpoints.gameCreate, { method: "POST", body, idempotencyKey: key, schema });
  try {
    return ((await send()).data as GameCreateResponse).game;
  } catch (err) {
    if (!(err instanceof ApiError) || err.code !== "in_flight") throw err;
    await sleep((err.retryAfterSec ?? 2) * 1000);
    return ((await send()).data as GameCreateResponse).game;
  }
}

export function useCreateBotGame(options: { navigate?: boolean } = {}) {
  const queryClient = useQueryClient();
  const router = useRouter();
  return useMutation({
    mutationFn: (body: GameCreateInput) => createBotGameOnce(body),
    onSuccess: (game) => {
      queryClient.setQueryData(qk.games.detail(game.ref), game);
      if (options.navigate ?? true) router.push(`/game/${game.ref}`);
    },
    meta: { object: "the game", errorUi: "inline" },
  });
}

const retryable = (err: unknown) =>
  err instanceof ApiError && (err.status === 0 ? err.code === "network" || err.code === "timeout" || err.code === "offline" : err.status >= 500);

/** POST /api/games/[ref]/complete with the 1 s / 4 s / 15 s retries (network and 5xx only). */
export async function completeBotGameRequest(
  ref: string,
  body: CompleteBody,
  delays: readonly number[] = COMPLETE_RETRY_DELAYS_MS,
  wait: (ms: number) => Promise<unknown> = sleep,
): Promise<CompleteResponse> {
  const schema = process.env.NODE_ENV === "production" ? undefined : CompleteResponseSchema;
  for (let attempt = 0; ; attempt++) {
    try {
      const { data } = await api(gamePath(endpoints.gameComplete, ref), { method: "POST", body, schema, keepalive: true });
      return data as CompleteResponse;
    } catch (err) {
      const delay = delays[attempt];
      if (delay === undefined || !retryable(err)) throw err;
      await wait(delay);
    }
  }
}

/** Seeds the finished game's snapshot and marks the game lists stale without refetching them. */
export function applyCompleted(queryClient: QueryClient, ref: string, result: CompleteResponse, plies: number): void {
  queryClient.setQueryData<GameSnapshot>(qk.games.detail(ref), (prev) =>
    prev ? { ...prev, status: result.status, phase: "ended" } : prev,
  );
  void queryClient.invalidateQueries({ queryKey: qk.games.detail(ref), refetchType: "none" });
  void queryClient.invalidateQueries({ queryKey: qk.games.all(), refetchType: "none" });
  // P3 (phase-03 plan §5.8): seed the game-over card's analysis status and legend block (lazy: not in /game's first load).
  void import("@/features/review/game-over/seed").then(
    (m) => m.seedReviewStatusFromComplete(queryClient, ref, result, plies),
    () => undefined,
  );
}

export function useCompleteBotGame(ref: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CompleteBody) => completeBotGameRequest(ref, body),
    onSuccess: (result, body) => applyCompleted(queryClient, ref, result, body.moves.length),
    onError: (err) => {
      if (err instanceof ApiError && err.code === "illegal_moves") {
        toast.error(COMPLETE_SAVE_FAILED_TEXT, { id: `complete:${ref}` });
        withSentry((Sentry) => Sentry.captureMessage("bot_complete_refused", { level: "error", tags: { game_ref: ref, code: err.code } }));
      }
    },
    meta: { object: "the game", errorUi: "inline" },
  });
}

export function useCancelLegacyChallenge() {
  const router = useRouter();
  return useMutation({
    mutationFn: async (gameReferenceId: string) => {
      await api("/api/chess/cancel-game", { method: "POST", body: { gameReferenceId } });
    },
    // fix-r13 item 3 (staging 6707e9a3: a 409 already_started still went to /play, leaving the game in progress with the
    // creator nowhere near it): only a cancelled challenge leaves; a refusal stays on the game (the zone says why).
    onSuccess: () => router.push("/play"),
    meta: { object: "the challenge", errorUi: "inline" },
  });
}

/** The cancel was refused because the friend already joined (409 `already_started`). */
export function friendAlreadyJoined(err: unknown): boolean {
  return err instanceof ApiError && err.status === 409;
}
