"use client";
// Cross-phase adapter (interface check §2.2): the two tournament rows of the channel table ("Tournament starting", "New
// tournaments") and the prompt's "Tournament starts" toggle render only under P12's `tournaments-v3` flag (phase-10
// plan §4.10, coverage C-24). P12 is not built, so the key is not in the flag registry: the lookup is guarded and
// answers false while it is missing. Swap: none. When P12 registers `tournaments-v3` (lib/flags/registry/p12.ts),
// `isFlagKey` turns true and the rows follow the server-evaluated flag in the viewer payload (`qk.me().flags`) like
// any `useFlag` read. tournament-rows.test.ts.
import { useContext, useSyncExternalStore } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { CHANNEL_KEYS, TOURNAMENT_CHANNEL_KEYS, type ChannelKey } from "@repo/contracts/http/notifications.plain";
import { qk } from "@/lib/api/keys";
import { subscribeDeferred } from "@/lib/flags/client";
import { flagEnv, flagFromMe, isFlagKey, type FlagEnv } from "@/lib/flags/registry";

export const TOURNAMENTS_FLAG = "tournaments-v3";

type MeFlags = { flags?: Record<string, boolean> | null } | null | undefined;

/**
 * The flag's value for a viewer payload, false while the key is not registered. `registered` is injectable for the
 * unit test (the real registry has no P12 file yet).
 */
export function tournamentRowsVisible(me: MeFlags, env: FlagEnv, registered: (key: string) => boolean = isFlagKey): boolean {
  if (!registered(TOURNAMENTS_FLAG)) return false;
  return flagFromMe(me, TOURNAMENTS_FLAG as Parameters<typeof flagFromMe>[1], env);
}

/** The channel rows to render, in the board's order, without the tournament rows unless they are visible. */
export function visibleChannelKeys(tournaments: boolean): ChannelKey[] {
  return CHANNEL_KEYS.filter((k) => tournaments || !TOURNAMENT_CHANNEL_KEYS.includes(k));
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
