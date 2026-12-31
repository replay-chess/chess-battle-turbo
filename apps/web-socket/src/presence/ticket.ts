// Presence tickets on the socket side (phase-10 plan §7.4, D8): the verifier the web's signer pairs with. One
// implementation in @repo/domain (shared with WEB/lib/presence/ticket.ts), the same key ring as the socket token
// (SOCKET_TOKEN_SECRET). The watcher is ALWAYS the socket's authenticated user (from its token), never a client field.
import type { KeyRing } from "@repo/contracts/internal/auth";
import { verifyPresenceTicket, type PresenceTicketFailure } from "@repo/domain/presence/ticket";

export { verifyPresenceTicket, type PresenceTicketFailure };

/** True when `ticket` lets `watcher` watch `target` at `nowMs`; the failure reason is for metrics only. */
export function ticketAllows(
  ring: KeyRing,
  ticket: string,
  watcher: string,
  target: string,
  nowMs: number,
): { ok: true; exp: number } | { ok: false; reason: PresenceTicketFailure } {
  const result = verifyPresenceTicket(ticket, ring, { watcher, target, now: new Date(nowMs) });
  return result.ok ? { ok: true, exp: result.claims.exp } : { ok: false, reason: result.reason };
}
