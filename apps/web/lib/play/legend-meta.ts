// The `GameMetaV1` of a game started from a legend position, computed from Phase 8's `PositionDetail` fields alone
// (header, the last ≤ 120 prefix moves, the first kept move number, the position card with the "after" label). After
// the P8 swap (p8-swap.patch) P8's `getPositionForPlay` DTO has no `meta`, so the adapter derives it here; today the
// adapter takes P2's `metaForPosition` instead, and legend-source.int.test.ts proves the two agree on every seeded
// practice position. Pure.
import type { GameMetaV1Input } from "@repo/db/json";
import { headerLeft } from "@repo/game-core/rules/describe";
import type { PositionDetail } from "./legend-play";

const MAX_PREFIX = 120;
/** Seed rows of opening positions name both players "Various": not a legend header (P2 `metaForPosition`). */
const PLACEHOLDER_PLAYER = /^(various|unknown|nn|\?|-)$/i;
const realName = (name: string): string | null => {
  const v = name.trim().slice(0, 60);
  return v && !PLACEHOLDER_PLAYER.test(v) ? v : null;
};

type MetaSource = Pick<PositionDetail, "white" | "black" | "event" | "year" | "prefixSans" | "startPly" | "heroSide">;

export function metaFromDetail(p: MetaSource): GameMetaV1Input {
  const all = p.prefixSans.trim() ? p.prefixSans.trim().split(/\s+/) : [];
  const usable = all.every((s) => s.length <= 8);
  const sans = usable ? all.slice(-MAX_PREFIX) : [];
  const firstPly = p.startPly - sans.length;
  const prefixStartMoveNo = sans.length ? Math.floor(firstPly / 2) + 1 : 1;
  const lastPly = p.startPly - 1;
  const last = sans.length ? `${Math.floor(lastPly / 2) + 1}${lastPly % 2 === 1 ? "…" : "."}${sans[sans.length - 1]}` : null;
  const afterLabel = last && `after ${last}`.length <= 16 ? `after ${last}` : null;
  const white = realName(p.white);
  const black = realName(p.black);
  const event = p.event?.trim() ? p.event.trim().slice(0, 80) : null;
  return {
    v: 1,
    header: white && black ? headerLeft({ kind: "legend", white, black, year: p.year }).slice(0, 80) : "",
    prefixSan: sans,
    prefixStartMoveNo,
    position:
      white && black
        ? { name: `${white} vs ${black}`.slice(0, 80), event, year: p.year, afterLabel, legendSide: p.heroSide }
        : null,
  };
}
