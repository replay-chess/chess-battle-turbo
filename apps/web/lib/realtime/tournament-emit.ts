// The web's tournament emits (phase-12 plan §7.5 WS-3, §7.7 rows `tournament:player_joined` / `player_left`): P2's
// `POST /internal/emit` body `{ v: 1, targets: [{ room: "tournament:<slug>" }], event, data, dedupeKey }`, signed by
// internalFetch() with kid `web` (the socket's per-caller allow-list lets `web` emit every event). The payload is
// validated against CT/socket/tournament.ts first. Runs inside `after()` and never throws: a lost emit costs the lobby
// list one join until the next focus refetch (TOU-3), and the socket's standings mirror re-reads a participant it does
// not know before refusing `find_match` (plan §8.5).
//
// Server code without `import "server-only"` (the tsx route walkers load the route modules that import this).
import { ROOM } from "@repo/contracts/socket/rooms";
import {
  TournamentPlayerJoinedEvent,
  TournamentPlayerLeftEvent,
} from "@repo/contracts/socket/tournament";
import type { PersonLite } from "@repo/contracts/http/tournaments";
import { getRouteDeps } from "@/lib/api/context";
import { internalFetch } from "@/lib/internal/fetch";

export const TOURNAMENT_EMIT_TIMEOUT_MS = 2_000;

let fetchImpl: typeof fetch | undefined;

/** Test seam: the transport internalFetch uses for these emits; returns a restore function. */
export function setTournamentEmitTransport(next: typeof fetch | undefined): () => void {
  const previous = fetchImpl;
  fetchImpl = next;
  return () => {
    fetchImpl = previous;
  };
}

type EmitName = "tournament:player_joined" | "tournament:player_left";

function log(level: "warn", message: string, context: Record<string, string | number>): void {
  try {
    getRouteDeps().log(level, message, context);
  } catch {
    // Outside a request (a script).
  }
}

async function emit(event: EmitName, slug: string, data: unknown, dedupeKey: string): Promise<boolean> {
  try {
    const res = await internalFetch("/internal/emit", {
      body: { v: 1, targets: [{ room: ROOM.tournament(slug) }], event, data, dedupeKey },
      timeoutMs: TOURNAMENT_EMIT_TIMEOUT_MS,
      ...(fetchImpl ? { fetchImpl } : {}),
    });
    await res.arrayBuffer().catch(() => undefined);
    if (!res.ok) log("warn", "tournament.emit_refused", { event, status: res.status });
    return res.ok;
  } catch (err) {
    log("warn", "tournament.emit_failed", { event, error: err instanceof Error ? err.name : "unknown" });
    return false;
  }
}

/** `tournament:player_joined` to the tournament room after TOU-4a committed. */
export async function emitPlayerJoined(
  slug: string,
  input: { player: PersonLite; count: number; seed: number; joinOrder: number; at: number },
): Promise<boolean> {
  const parsed = TournamentPlayerJoinedEvent.safeParse({ slug, ...input });
  if (!parsed.success) {
    log("warn", "tournament.emit_invalid", { event: "tournament:player_joined" });
    return false;
  }
  return emit("tournament:player_joined", slug, parsed.data, `tj:${slug}:${input.joinOrder}`.slice(0, 120));
}

/** `tournament:player_left` to the tournament room after TOU-4b committed. */
export async function emitPlayerLeft(slug: string, input: { playerRef: string; count: number; at: number }): Promise<boolean> {
  const parsed = TournamentPlayerLeftEvent.safeParse({ slug, ...input });
  if (!parsed.success) {
    log("warn", "tournament.emit_invalid", { event: "tournament:player_left" });
    return false;
  }
  return emit("tournament:player_left", slug, parsed.data, `tl:${slug}:${input.playerRef}:${input.at}`.slice(0, 120));
}
