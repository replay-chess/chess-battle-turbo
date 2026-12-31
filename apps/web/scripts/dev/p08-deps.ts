// The domain functions the P8 persona writer takes (packages/db/seed/p08-personas.ts `P08Deps`), loaded from their
// owners so persona rows are what the product writes: the opening card key (@repo/chess-training/items) and its first
// GOOD schedule (@repo/chess-training/fsrs, as LRN-3 grades a clean first drill), and the bot-game checkpoint the
// routes run (lib/games/checkpoint.server.ts). Loaded on demand: only a P8 reset needs them.
import type { P08Deps } from "@repo/db/seed/p08-personas";

export async function loadP08Deps(): Promise<P08Deps> {
  const items = await import("@repo/chess-training/items");
  const fsrs = await import("@repo/chess-training/fsrs");
  const { checkpointBotGame } = await import("../../lib/games/checkpoint.server");
  const deps: P08Deps = {
    openingItemKey: (id) => items.openingItemKey(id),
    goodCard: (at, timeZone, itemKey) => {
      const s = fsrs.scheduleCard({ ...fsrs.newCardRow(at), fuzzKey: itemKey }, "good", at, { timeZone });
      return { ...s.card, mastery: s.mastery };
    },
    checkpoint: async (db, ref, userId, body) => {
      const r = await checkpointBotGame(db as never, ref, userId, body);
      return { applied: r.applied };
    },
  };
  // Probe: the key codec keeps its prefix (a changed contract fails the reset before any write).
  if (!deps.openingItemKey(1n).startsWith("o_")) throw new Error("[personas] @repo/chess-training/items openingItemKey changed its prefix");
  return deps;
}
