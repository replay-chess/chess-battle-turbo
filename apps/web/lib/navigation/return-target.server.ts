// resolveReturnTarget(path) on the catalogue (phase-11 plan §8.3, D23, §5.2 "S11–S14": 0 DB statements on a Data
// Cache hit). Server only: binds the pure resolver of ./return-to.ts to the P8-named loaders of the P11 catalogue
// adapter (lib/data/p11-catalog-source.server.ts, unstable_cache with P8's tags). After P8 merges, that adapter
// re-exports P8's loaders and this file does not change.
import "server-only";
import { getLegendDetail, getOpeningDetail, getPosition, lastMoveLabel } from "@/lib/data/p11-catalog-source.server";
import type { ReturnTarget } from "@repo/contracts/http/return-target";
import { resolveReturnTargetWith, safeReturnPath, returnTargetPath, type ReturnTargetLoaders } from "./return-to";

export const catalogReturnLoaders: ReturnTargetLoaders = {
  async position(slugOrRef) {
    const p = await getPosition(slugOrRef);
    if (!p) return null;
    return {
      white: p.white,
      black: p.black,
      event: p.event,
      year: p.year,
      fen: p.fen,
      sideToMove: p.sideToMove,
      lastMove: lastMoveLabel(p),
    };
  },
  async legend(slugOrRef) {
    const l = await getLegendDetail(slugOrRef);
    return l ? { name: l.name } : null;
  },
  async opening(slugOrRef) {
    const o = await getOpeningDetail(slugOrRef);
    return o ? { eco: o.eco, name: o.name, fen: o.fen, userColor: o.userColor } : null;
  },
};

/** The target for a return path (safe or not: an unsafe one is null). Query and hash are ignored. */
export async function resolveReturnTarget(path: string | null | undefined): Promise<ReturnTarget | null> {
  if (!path) return null;
  const safe = safeReturnPath(returnTargetPath(path));
  return safe ? resolveReturnTargetWith(safe, catalogReturnLoaders) : null;
}
