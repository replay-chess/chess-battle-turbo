"use client";

// PLAY-1 for a legend practice game from the entry page (phase-08 plan S14, §5.3 S3/S4 step 2): `POST /api/games`
// with `mode: "LEGEND_BOT"` and an Idempotency-Key kept in sessionStorage under `rc:start:<slug>:<entry>` before the
// call, so a reload resends the same key and gets the same game (`Idempotent-Replayed`). Not optimistic: it creates the
// ref the next route needs. On success → `router.replace('/game/<ref>')`; the key is deleted after the navigation.
// One silent retry on 409 in_flight (P2's createBotGameRequest). Errors stay inline (the caller shows them): 402 still
// goes to the paywall through the QueryProvider (`errorUi: "inline"` keeps 402 global).

import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import type { GameCreateInput, LegendEntry } from "@repo/contracts/http/games";
import { createBotGameRequest } from "@/lib/api/mutations/games";

export type StartLegendInput = { slug: string; entry: LegendEntry; color?: "w" | "b" };

/** `rc:start:<slug>:<entry>` (plan §5.3). */
export function startKeySlot(slug: string, entry: LegendEntry): string {
  return `rc:start:${slug}:${entry}`;
}

/** The create body S14 sends. */
export function startBody(input: StartLegendInput): GameCreateInput {
  return {
    mode: "LEGEND_BOT",
    start: { kind: "legend_position", slug: input.slug },
    reason: input.entry === "next" ? "next" : "new",
    entry: input.entry,
    ...(input.color ? { color: input.color } : {}),
  };
}

type KeyStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function store(): KeyStore | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function newKey(): string {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID();
  const b = new Uint8Array(16);
  c?.getRandomValues?.(b);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** The slot's key (written before the call), or a fresh one. Never throws (storage may be blocked). */
export function startKey(slot: string, s: KeyStore | null = store()): string {
  try {
    const saved = s?.getItem(slot);
    if (saved && /^[0-9a-f-]{36}$/i.test(saved)) return saved;
  } catch {
    // unreadable: a fresh key
  }
  const key = newKey();
  try {
    s?.setItem(slot, key);
  } catch {
    // the key still works for this request
  }
  return key;
}

export function useStartLegendGame() {
  const router = useRouter();
  return useMutation({
    mutationFn: async (input: StartLegendInput) => {
      const slot = startKeySlot(input.slug, input.entry);
      const game = await createBotGameRequest(startBody(input), startKey(slot));
      return { ref: game.ref, slot };
    },
    onSuccess: ({ ref, slot }) => {
      router.replace(`/game/${ref}`);
      // After the navigation started: a reload of this page now redirects to the game (S14 resume) instead.
      setTimeout(() => {
        try {
          store()?.removeItem(slot);
        } catch {
          // nothing to clean
        }
      }, 0);
    },
    meta: { object: "the game", errorUi: "inline" },
  });
}
