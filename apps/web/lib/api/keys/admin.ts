// Domain `admin` (P12; phase-12 plan §5.1). `qk.admin.list(entity, f)` is shared with P12-G2's tournament screens.
import { norm, type Filters } from "./norm";

export type AdminListEntity = "positions" | "legends" | "tournaments" | "reports";

export const adminKeys = {
  admin: {
    all: () => ["admin"] as const,
    /** ADM-1; RSC-seeded, stale after any admin mutation. */
    metrics: () => ["admin", "metrics"] as const,
    /** ADM-11; client only, polled every 30 s while the tab is visible (§5.9). */
    health: () => ["admin", "health"] as const,
    /** ADM-2 (infinite). */
    activity: (f: Filters) => ["admin", "activity", norm(f)] as const,
    /** ADM-3/6/8/12 (infinite where paged); mutation responses patch the row. */
    list: (entity: AdminListEntity | (string & {}), f: Filters) => ["admin", entity, norm(f)] as const,
    detail: (entity: string, ref: string) => ["admin", entity, "detail", ref] as const,
  },
};
