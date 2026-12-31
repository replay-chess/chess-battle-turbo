// The queue commands (phase-09 plan 7.3): `queue:join` and `queue:leave`, spread into the v2 COMMAND_TABLE. Payloads
// are parsed by commands/index.ts with the contract schemas (CT/socket/queue.ts) before they arrive here; the
// per-socket window (1 join per 2 s) is COMMANDS' rate. A server without a matchmaker (no database) answers `internal`.
// P12 (phase-12 plan D12-16, §8.13): an accepted `queue:join` ends the member's arena searches (the newest search wins;
// `tournament:search_ended { reason: "moved" }` to their user room).
import type { CommandAck } from "@repo/contracts/socket/commands";
import { fail, type CommandTable } from "../commands/context";

export const queueCommands: CommandTable = {
  async "queue:join"(ctx, socket, payload) {
    if (!ctx.queue) return fail("internal");
    const ack = (await ctx.queue.join(socket, payload)) as CommandAck<"queue:join">;
    if (ack.ok) ctx.tournaments?.removeUserFromPools((socket.data as { userRef: string }).userRef, "moved");
    return ack;
  },

  "queue:leave"(ctx, socket) {
    if (!ctx.queue) return { ok: true };
    return ctx.queue.leave(socket);
  },
};
