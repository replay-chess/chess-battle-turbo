"use client";
// The Online tab (phase-09 plan §4.1, §8.3; board V3PlayHub `tO`): "Position" (Legend Position / Standard Start) and
// its line. With `online-legend-pool` off, or fewer than 3 balanced positions, the segment hides and the line says
// everyone starts from the standard position.
import { Segmented } from "@/components/ui/segmented";
import { ONLINE_LEGEND_HINT, ONLINE_START_ONLY } from "./hub-copy";
import type { OnlinePos } from "./hub-state";

const ITEMS: { value: OnlinePos; label: string }[] = [
  { value: "legend", label: "Legend Position" },
  { value: "start", label: "Standard Start" },
];

export function OnlineOptions({ pos, onPos, legendAvailable, disabled }: { pos: OnlinePos; onPos: (p: OnlinePos) => void; legendAvailable: boolean; disabled?: boolean }) {
  if (!legendAvailable) {
    return (
      <p className="hub-soft hub-small hub-p" data-testid="hub-online-start-only">
        {ONLINE_START_ONLY}
      </p>
    );
  }
  return (
    <div className="hub-col" data-testid="hub-online">
      <span className="hub-lbl">Position</span>
      <Segmented value={pos} onValueChange={onPos} items={ITEMS} aria-label="Position" fill disabled={disabled} data-testid="hub-online-pos" />
      <p className="hub-soft hub-small hub-p hub-short-hide">{ONLINE_LEGEND_HINT}</p>
    </div>
  );
}
