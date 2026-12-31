"use client";

// PLAY-1 for a legend practice game from the entry page (phase-08 plan S14, §5.3 S3/S4 step 2): `POST /api/games`
// with `mode: "LEGEND_BOT"` and ONE Idempotency-Key per start (lib/api/intent-key.ts, fix-r5 F1), recorded in
// sessionStorage under `rc:start:<slug>:<entry>` while the request runs, so a reload during it resends the same key and
// gets the same game (`Idempotent-Replayed`). Not optimistic: it creates the ref the next route needs. On success →
// `router.replace('/game/<ref>')` and the key is deleted after the navigation started; on an error it is deleted at
// once (a retry is a new intent: never the stored replay of the failed one).
// One silent retry on 409 in_flight (P2's createBotGameRequest). Errors stay inline (the caller shows them): 402 still
// goes to the paywall through the QueryProvider (`errorUi: "inline"` keeps 402 global).

import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import type { GameCreateInput, LegendEntry } from "@repo/contracts/http/games";
import { beginIntent, endIntent, intentStore, type IntentStore } from "@/lib/api/intent-key";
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

/** The slot's in-flight key (a reload during the request), or a fresh one recorded for this start. Never throws. */
export function startKey(slot: string, store: IntentStore | null = intentStore(), now: number = Date.now()): string {
  return beginIntent(slot, now, store);
}

export function useStartLegendGame() {
  const router = useRouter();
  return useMutation({
    mutationFn: async (input: StartLegendInput) => {
      const slot = startKeySlot(input.slug, input.entry);
      const key = startKey(slot);
      try {
        const game = await createBotGameRequest(startBody(input), key);
        return { ref: game.ref, slot, key };
      } catch (err) {
        endIntent(slot, key);
        throw err;
      }
    },
    onSuccess: ({ ref, slot, key }) => {
      router.replace(`/game/${ref}`);
      // After the navigation started: a reload of this page now redirects to the game (S14 resume) instead.
      setTimeout(() => endIntent(slot, key), 0);
    },
    meta: { object: "the game", errorUi: "inline" },
  });
}
