"use client";
// The tournament rows of the notifications settings (phase-10 plan §4.10, coverage C-24; phase-12 plan D12-19 / owner
// O12-14). Phase 10 built this as a cross-phase adapter that hid both rows while P12's `tournaments-v3` was not in the
// flag registry; P12 registered the flag (lib/flags/registry/p12.ts) and swapped it (P12-E2, interface check §3):
//   - "Tournament starting" (`tournament_start`) and the prompt's "Tournament starts" toggle follow the server-evaluated
//     `tournaments-v3` in the viewer payload (`qk.me().flags`), like any `useFlag` read: P12 sends the T−5 reminder.
//   - "New tournaments" (`tournament_new`) stays hidden whatever the flag says: P12 builds no new-tournament alert
//     (D12-19; the boards' "Tell me when one opens" is not built either). Its preference keys stay in the contract.
// The `registered` guard stays: a branch without the P12 registry file answers false instead of throwing. Tests:
// notifications.test.ts "tournament rows".
import { useContext, useSyncExternalStore } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { CHANNEL_KEYS, TOURNAMENT_CHANNEL_KEYS, type ChannelKey } from "@repo/contracts/http/notifications.plain";
import { qk } from "@/lib/api/keys";
import { subscribeDeferred } from "@/lib/flags/client";
import { flagEnv, flagFromMe, isFlagKey, type FlagEnv } from "@/lib/flags/registry";

export const TOURNAMENTS_FLAG = "tournaments-v3";

type MeFlags = { flags?: Record<string, boolean> | null } | null | undefined;

/** The flag's value for a viewer payload, false while the key is not registered (`registered` is injectable for tests). */
export function tournamentRowsVisible(me: MeFlags, env: FlagEnv, registered: (key: string) => boolean = isFlagKey): boolean {
  if (!registered(TOURNAMENTS_FLAG)) return false;
  return flagFromMe(me, TOURNAMENTS_FLAG as Parameters<typeof flagFromMe>[1], env);
}

/** The tournament channel P12 never sends (D12-19 / O12-14): hidden even with `tournaments-v3` on. */
export const HIDDEN_TOURNAMENT_CHANNELS: readonly ChannelKey[] = ["tournament_new"];

/**
 * The channel rows to render, in the board's order: `tournament_start` only while the tournament rows are visible,
 * `tournament_new` never.
 */
export function visibleChannelKeys(tournaments: boolean): ChannelKey[] {
  return CHANNEL_KEYS.filter((k) => !HIDDEN_TOURNAMENT_CHANNELS.includes(k) && (tournaments || !TOURNAMENT_CHANNEL_KEYS.includes(k)));
}

const noop = () => {};

/** `tournamentRowsVisible` for the current viewer (the same cache read as `useFlag`; false outside a QueryProvider). */
export function useTournamentRowsVisible(forced?: boolean): boolean {
  const client = useContext(QueryClientContext);
  const env = flagEnv();
  const read = () => tournamentRowsVisible(client?.getQueryData<MeFlags>(qk.me()), env);
  const live = useSyncExternalStore((cb) => (client ? subscribeDeferred(client, cb) : noop), read, read);
  return forced ?? live;
}
