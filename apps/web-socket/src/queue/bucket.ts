// Queue buckets (phase-09 plan 8.2.2, 8.2.3): one per group and start, keyed `"{ns}{group}:std"` or
// `"{ns}{group}:legend:{slug}"` (game-core `bucketKey`). A bucket holds every preset of its group: same presets pair at
// once, neighbouring presets merge once both waited MERGE_PRESETS_AT_MS. One entry per user across all buckets
// (the Matchmaker's index).
import type { LegendPoolEntry, QueueEntry, QueueGroup, QueueStart } from "@repo/game-core/matchmaking/types";
import type { RatedPool } from "../game/ratingCache";

/** The socket's entry (plan 8.2.3) plus what the match needs. */
export interface Entry extends QueueEntry {
  pool: RatedPool;
  bucketKey: string;
  /** Membership (unix s) from the joining socket's token. */
  ent: number;
}

export class Bucket {
  readonly entries = new Map<string, Entry>();

  constructor(
    readonly key: string,
    readonly group: QueueGroup,
    readonly start: QueueStart,
    readonly position: LegendPoolEntry | null,
  ) {}

  add(entry: Entry): void {
    this.entries.set(entry.userRef, entry);
  }

  remove(userRef: string): Entry | null {
    const e = this.entries.get(userRef) ?? null;
    this.entries.delete(userRef);
    return e;
  }

  list(): Entry[] {
    return [...this.entries.values()];
  }

  get size(): number {
    return this.entries.size;
  }
}

/** "MK" for "Martin Kowalski", "A" for "alice". */
export function initialsOf(name: string): string {
  const words = name.trim().split(/[\s_.-]+/).filter(Boolean);
  const letters = (words.length >= 2 ? [words[0]![0], words[words.length - 1]![0]] : [words[0]?.[0]]).filter(Boolean);
  return letters.join("").toUpperCase().slice(0, 3);
}
