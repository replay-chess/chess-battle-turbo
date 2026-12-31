// Position rotation by time slices (phase-12 plan §8.6, O12-4): `n` positions share the arena's duration equally,
// `slot(now) = clamp(floor((now − startedAt) / sliceMs), 0, n − 1)`. A game takes the slot of the moment it is
// paired; a host start moves `startedAt`, so slots follow the real start. Before the start (the lobby) the slot is 0
// ("Round 1 position"). Clients compute it locally from the snapshot. Pure: no Prisma, no env, no I/O.

import { toMs as ms, type Instant } from "./phase";

export interface SlotInput {
  /** NULL until the arena starts. */
  startedAt: Instant | null;
  durationMinutes: number;
  positionsCount: number;
}

function checked(t: SlotInput): void {
  if (!Number.isInteger(t.positionsCount) || t.positionsCount < 1) throw new RangeError("an arena has at least one position");
  if (!Number.isInteger(t.durationMinutes) || t.durationMinutes < 1) throw new RangeError("durationMinutes must be a positive integer");
}

/** The length of one slice in ms. */
export function sliceMs(t: Pick<SlotInput, "durationMinutes" | "positionsCount">): number {
  return (t.durationMinutes * 60_000) / t.positionsCount;
}

/** The 0-based position order in play at `now`. */
export function slotAt(t: SlotInput, now: Instant): number {
  checked(t);
  if (t.startedAt == null || t.positionsCount === 1) return 0;
  // Integer arithmetic (elapsed × n / duration) so slice boundaries are exact for any n.
  const i = Math.floor(((ms(now) - ms(t.startedAt)) * t.positionsCount) / (t.durationMinutes * 60_000));
  return Math.min(t.positionsCount - 1, Math.max(0, i));
}

/**
 * When the slot after the current one starts (for "Next position in 4:12"), or null when the current slot is the
 * last one or the arena has not started.
 */
export function nextSlotAt(t: SlotInput, now: Instant): Date | null {
  checked(t);
  if (t.startedAt == null) return null;
  const i = slotAt(t, now);
  if (i >= t.positionsCount - 1) return null;
  // ceil of (i + 1) × duration / n: the first whole millisecond of slot i + 1, so slotAt(t, nextSlotAt) is i + 1.
  return new Date(ms(t.startedAt) + Math.ceil(((i + 1) * t.durationMinutes * 60_000) / t.positionsCount));
}
