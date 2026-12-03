// `presence:watch` / `presence:unwatch` (phase-10 plan §7.4, §8.8; D8), spread into the v2 COMMAND_TABLE. Payloads are
// parsed by commands/index.ts with the contract schemas (CT/socket/presence.ts) and rate-limited there
// (PRESENCE_WATCH_RATE). Rules:
//   - entitled sockets only (`ent` in the future, architecture X18): otherwise `not_member`;
//   - each target needs a ticket the web signed for THIS socket's user and that target; an invalid or expired ticket
//     drops that target from the ack (never an error), so the ack never says who is online without a ticket;
//   - more than PRESENCE_WATCH_MAX_PER_SOCKET watched refs → `watch_limit` (nothing added);
//   - a socket never watches its own user;
//   - a ticket signed before a block between the pair or before the target went private is refused like an invalid
//     one (PresenceRegistry.ticketRevoked; verify-1 F2);
//   - and, with a database, the targets that passed are checked against Postgres in ONE statement (public profile, no
//     block either way: Matchmaker.presenceAllowed), so the in-memory revocations are not the only guard: a block made
//     while the blocker had no socket, or before a restart, still ends presence (verify-2 N1). A failed read watches
//     nothing (fails closed).
import { PRESENCE_WATCH_MAX_PER_SOCKET, type PresenceState } from "@repo/contracts/socket/presence";
import type { AckError, CommandAck } from "@repo/contracts/socket/commands";
import { dataOf, type CommandTable } from "../commands/context";
import { ticketAllows } from "./ticket";

function failWith(code: AckError["code"]): AckError {
  return { ok: false, code };
}

export const presenceCommands: CommandTable = {
  async "presence:watch"(ctx, socket, payload) {
    const presence = ctx.presence;
    if (!presence) return failWith("internal") as CommandAck<"presence:watch">;
    const data = dataOf(socket);
    const now = ctx.now();
    if (!(data.ent * 1000 > now)) return failWith("not_member") as CommandAck<"presence:watch">;
    const allowed: string[] = [];
    for (const target of payload.targets) {
      if (target.userRef === data.userRef || allowed.includes(target.userRef)) continue;
      const verdict = ticketAllows(ctx.env.socketKeys, target.ticket, data.userRef, target.userRef, now);
      if (verdict.ok && presence.ticketRevoked(data.userRef, target.userRef, verdict.exp)) {
        ctx.metrics.count("ws.presence.ticket_refused", { reason: "revoked" });
      } else if (verdict.ok) allowed.push(target.userRef);
      else ctx.metrics.count("ws.presence.ticket_refused", { reason: verdict.reason });
    }
    const gate = allowed.length > 0 && ctx.queue ? await ctx.queue.presenceAllowed(data.userRef, allowed) : null;
    // The socket left while the gate read ran: its disconnect cleanup already ran, so register nothing.
    if (!socket.connected) return { ok: true, states: [] };
    if (gate) {
      for (let i = allowed.length - 1; i >= 0; i--) {
        if (gate.has(allowed[i]!)) continue;
        ctx.metrics.count("ws.presence.ticket_refused", { reason: "blocked_or_private" });
        allowed.splice(i, 1);
      }
    }
    const already = presence.watchedCount(socket.id);
    const fresh = allowed.filter((ref) => !presence.isWatching(socket.id, ref));
    if (already + fresh.length > PRESENCE_WATCH_MAX_PER_SOCKET) return failWith("watch_limit") as CommandAck<"presence:watch">;
    const states: PresenceState[] = presence.watch(socket.id, allowed);
    ctx.metrics.count("ws.presence.watch", { targets: String(allowed.length) });
    return { ok: true, states };
  },

  "presence:unwatch"(ctx, socket, payload) {
    ctx.presence?.unwatch(socket.id, payload.userRefs);
    return { ok: true };
  },
};
