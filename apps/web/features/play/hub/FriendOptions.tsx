"use client";
// The Friend tab (phase-09 plan §4.1, §8.5; board V3PlayHub `tF`): "Start From" (Start Position / A Legend Position;
// the legend start uses the Legend tab's selection, shown as a one-line chip with Change), the Rated switch (on by
// default, D1; off and disabled with the casual note when the start can't be rated) and the link note.
import { Segmented } from "@/components/ui/segmented";
import { SwitchRow } from "@/components/ui/switch";
import { FRIEND_CASUAL, FRIEND_START_HINT } from "./hub-copy";
import type { FriendStart } from "./hub-state";

const START_ITEMS: { value: FriendStart; label: string }[] = [
  { value: "start", label: "Start Position" },
  { value: "legend", label: "A Legend Position" },
];

export function FriendOptions({
  start,
  onStart,
  legendName,
  onChangeLegend,
  rated,
  ratedEligible,
  onRated,
  disabled,
}: {
  start: FriendStart;
  onStart: (s: FriendStart) => void;
  /** "Kasparov vs Topalov, Wijk aan Zee 1999"; null when there are no legend positions (the option is disabled). */
  legendName: string | null;
  /** Switches to the Legend tab to pick another position. */
  onChangeLegend: () => void;
  rated: boolean;
  ratedEligible: boolean;
  onRated: (v: boolean) => void;
  disabled?: boolean;
}) {
  const items = START_ITEMS.map((i) => (i.value === "legend" && !legendName ? { ...i, disabled: true } : i));
  return (
    <div className="hub-col" data-testid="hub-friend">
      <span className="hub-lbl" id="hub-from-label">
        Start From
      </span>
      <Segmented value={start} onValueChange={onStart} items={items} aria-label="Start from" fill disabled={disabled} data-testid="hub-friend-start" />
      {start === "legend" && legendName ? (
        <div className="hub-legchip" data-testid="hub-friend-legend">
          <span className="hub-legchip__t">{legendName}</span>
          <button type="button" className="hub-link" onClick={onChangeLegend} disabled={disabled} data-testid="hub-friend-change">
            Change
          </button>
        </div>
      ) : null}
      <SwitchRow
        label="Rated"
        description={ratedEligible ? undefined : FRIEND_CASUAL}
        checked={ratedEligible && rated}
        onCheckedChange={onRated}
        disabled={disabled || !ratedEligible}
        data-testid="hub-friend-rated"
      />
      <p className="hub-soft hub-small hub-p">{FRIEND_START_HINT}</p>
    </div>
  );
}
