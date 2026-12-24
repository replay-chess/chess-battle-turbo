// The four arena commands (phase-12 plan §7.6; CT/socket/tournament.ts), spread into the v2 COMMAND_TABLE. Payloads
// are parsed by commands/index.ts with the contract schemas (`{ slug }` only: identity is the token's `sub`, never a
// payload field) and rate-limited there per socket (watch 10 / 10 s, find_match 1 / 2 s). While TOURNAMENT_ENGINE is off
// there is no runtime and every command acks `not_found` (interface check D-E): the legacy lobby events are untouched.
import type { CommandAck } from "@repo/contracts/socket/commands";
import { fail, type CommandTable } from "../commands/context";

export const tournamentCommands: CommandTable = {
  async "tournament:watch"(ctx, socket, payload) {
    if (!ctx.tournaments) return fail("not_found");
    return (await ctx.tournaments.watch(socket, payload.slug)) as CommandAck<"tournament:watch">;
  },

  "tournament:unwatch"(ctx, socket, payload) {
    if (!ctx.tournaments) return fail("not_found");
    return ctx.tournaments.unwatch(socket, payload.slug);
  },

  async "tournament:find_match"(ctx, socket, payload) {
    if (!ctx.tournaments) return fail("not_found");
    return (await ctx.tournaments.findMatch(socket, payload.slug)) as CommandAck<"tournament:find_match">;
  },

  "tournament:cancel_search"(ctx, socket, payload) {
    if (!ctx.tournaments) return fail("not_found");
    return ctx.tournaments.cancelSearch(socket, payload.slug);
  },
};
