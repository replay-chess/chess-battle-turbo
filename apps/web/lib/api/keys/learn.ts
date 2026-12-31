// Domain `learn`: lesson progress (phase-08 plan §5.2). Private (`LRN-1`, `no-store`); seeded by the hub RSC and patched
// by `LRN-2` responses (`setQueryData`).
export const learnKeys = {
  learn: {
    all: () => ["learn"] as const,
    /** LRN-1 `GET /api/learn/progress?legend=<slug>` or `?scope=all`. */
    progress: (scope: "all" | `legend:${string}`) => ["learn", "progress", scope] as const,
  },
};
