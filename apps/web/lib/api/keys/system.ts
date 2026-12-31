// System domains: search, the maintenance notice and return targets (phase-11 plan §5.1).
export const systemKeys = {
  /** `scope` picks the path: public → GET /api/search, member → GET /api/me/search. `q` is the normalised query. */
  search: (scope: "public" | "member", q: string) => ["search", scope, q] as const,
  system: {
    /** GET /api/system/notice; also written by the socket's `system:notice` and a 503 `maintenance` answer. */
    notice: () => ["system", "notice"] as const,
  },
  /** GET /api/return-target; `path` is the normalised pathname (no query, no hash), so destinations share one entry. */
  returnTarget: (path: string) => ["returnTarget", path] as const,
};
