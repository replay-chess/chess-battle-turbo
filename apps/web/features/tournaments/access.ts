// Who may see an arena (fix-r16 item 1; phase-12 plan D12-8 revised by the Phase 12 dev tester pass of 2026-12-24).
//
// D12-8 made invite-only arenas unlisted but readable by slug. The tester found the cost: anyone holding (or guessing)
// a slug saw the name, the countdown, the positions, the format and the player list of a private arena, although its
// join was refused (403 `invite_required`). The rule now, enforced on the server for the pages, the public APIs and the
// socket room alike:
//
//   a PUBLIC arena is open to everyone (unchanged);
//   an INVITE-only arena is open to its participants (and its host), to admins, and to a viewer presenting its current
//   invite code (`c`, the code the invite link carries); everyone else gets the neutral "this arena is invite-only"
//   page, and the public reads answer 404 `not_found` (the same answer as an unknown slug: nothing is revealed).
//
// Pure: the inputs are read by the caller (lib/data/tournaments.ts `arenaAccessFor`).
import { normalizeInviteCode } from "@repo/contracts/http/tournaments";

export type ArenaAccessInput = {
  visibility: "public" | "invite";
  /** The arena's current invite code (null for a public arena, or one without a code). */
  inviteCode: string | null;
  /** `c` as the viewer sent it (any case or spacing; normalised here). */
  presentedCode: string | null | undefined;
  participant: boolean;
  host: boolean;
  admin: boolean;
};

/** True when the presented code is the arena's current invite code. */
export function inviteCodeMatches(inviteCode: string | null, presented: string | null | undefined): boolean {
  if (!inviteCode || !presented) return false;
  try {
    return normalizeInviteCode(presented) === inviteCode;
  } catch {
    return false;
  }
}

export function canSeeArena(a: ArenaAccessInput): boolean {
  if (a.visibility === "public") return true;
  return a.participant || a.host || a.admin || inviteCodeMatches(a.inviteCode, a.presentedCode);
}
