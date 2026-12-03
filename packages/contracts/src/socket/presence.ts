// Profile presence over the socket (phase-10 plan §7.4, §8.8; D8). A viewer may watch a player only with a presence
// ticket the web signed for that pair (PLY-7 `presenceTicket`, `WEB/lib/presence/ticket.ts`; the socket verifies it
// with the same key ring, `WS/src/presence/ticket.ts`), so private profiles, blocking relations and non-members never
// learn who is online. The socket server answers from memory (`WS/src/presence/PresenceRegistry.ts`, no DB).
//
// `presence:state` goes to the watching sockets only and is emitted by the socket server itself, never through
// `/internal/emit`. It is distinct from P2's game-room `presence:update` (P2 H-09).
import { z } from "zod";
import { Ref } from "./game";

/** Targets per `presence:watch` call … */
export const PRESENCE_WATCH_MAX_TARGETS = 20;
/** … and watched refs per socket in total (older watches must be unwatched first). */
export const PRESENCE_WATCH_MAX_PER_SOCKET = 50;
/** `presence:watch` rate: this many calls per window per socket. */
export const PRESENCE_WATCH_RATE = { limit: 5, windowMs: 10_000 } as const;
/** `presence:state` is coalesced to at most one frame per target per this interval. */
export const PRESENCE_STATE_MIN_GAP_MS = 2_000;
/** Ticket lifetime; the client refreshes PLY-7 when its ticket is older than PRESENCE_TICKET_REFRESH_MS. */
export const PRESENCE_TICKET_TTL_SEC = 10 * 60;
export const PRESENCE_TICKET_REFRESH_MS = 9 * 60_000;
/** Ticket string cap (checked before any parse). */
export const PRESENCE_TICKET_MAX_CHARS = 400;
/** The ticket's `typ` claim (signed with the socket-token key ring, §7.10 `SOCKET_TOKEN_SECRET`). */
export const PRESENCE_TICKET_TYP = "presence" as const;

/** What a ticket asserts once verified: `w` (watcher userRef) may watch `t` (target userRef) until `exp` (unix s). */
export const PresenceTicketClaims = z.object({
  typ: z.literal(PRESENCE_TICKET_TYP),
  w: Ref,
  t: Ref,
  exp: z.number().int().min(0),
});
export type PresenceTicketClaims = z.infer<typeof PresenceTicketClaims>;

/** A live game the target plays, when spectating it is allowed (§8.8: members only, quick and tournament games). */
export const PresenceActivity = z.object({
  kind: z.literal("game"),
  gameRef: Ref,
  /** "Blitz 5+3" */
  label: z.string().max(32),
  spectatable: z.boolean(),
});
export type PresenceActivity = z.infer<typeof PresenceActivity>;

/** s→c `presence:state`, and one element of the watch ack. */
export const PresenceState = z.object({
  userRef: Ref,
  online: z.boolean(),
  activity: PresenceActivity.optional(),
});
export type PresenceState = z.infer<typeof PresenceState>;

/** c→s `presence:watch`. An invalid or expired ticket drops that target from the ack (never an error). */
export const PresenceWatchCommand = z.object({
  targets: z
    .array(z.object({ userRef: Ref, ticket: z.string().min(1).max(PRESENCE_TICKET_MAX_CHARS) }))
    .min(1)
    .max(PRESENCE_WATCH_MAX_TARGETS),
});
export type PresenceWatchCommand = z.infer<typeof PresenceWatchCommand>;
export const PresenceWatchOk = z.object({ ok: z.literal(true), states: z.array(PresenceState).max(PRESENCE_WATCH_MAX_TARGETS) });
export type PresenceWatchOk = z.infer<typeof PresenceWatchOk>;

/** c→s `presence:unwatch`. */
export const PresenceUnwatchCommand = z.object({ userRefs: z.array(Ref).min(1).max(PRESENCE_WATCH_MAX_PER_SOCKET) });
export type PresenceUnwatchCommand = z.infer<typeof PresenceUnwatchCommand>;
export const PresenceUnwatchOk = z.object({ ok: z.literal(true) });
export type PresenceUnwatchOk = z.infer<typeof PresenceUnwatchOk>;

/** The server → client event of this module (registry.ts spreads it with `to: ["watchers"]`). */
export const PRESENCE_EVENTS = { "presence:state": PresenceState } as const;
export type PresenceEventName = keyof typeof PRESENCE_EVENTS;
/**
 * `presence:state` worst case: a 25-character ref, a 25-character game ref, a 32-character label: 180 B (asserted by
 * test/presence.p10.test.ts).
 */
export const PRESENCE_STATE_BUDGET = 192;
/** The watch ack with 20 worst-case targets: 3,642 B (asserted by the same test). */
export const PRESENCE_WATCH_ACK_BUDGET = 3_840;
