"use client";
// "Time Control · {Group}" (phase-09 plan §4.1, §8.1): the nine presets in a 3-column mono ChipGroup; the group label
// follows the selected chip.
import { Chip, ChipGroup } from "@/components/ui/chip";
import { presetPool } from "@repo/game-core/rules/timeClass";
import { poolWord, TC_CHIPS, type TcPreset } from "./hub-state";

export function TimeControlPicker({ value, onChange, disabled }: { value: TcPreset; onChange: (tc: TcPreset) => void; disabled?: boolean }) {
  return (
    <fieldset className="hub-fs" data-testid="hub-tc">
      <legend id="hub-tc-legend" className="hub-lbl hub-legend">
        Time Control · {poolWord(presetPool(value))}
      </legend>
      <ChipGroup type="single" value={value} onValueChange={(v) => onChange(v as TcPreset)} columns={3} mono aria-labelledby="hub-tc-legend" disabled={disabled}>
        {TC_CHIPS.map((tc) => (
          <Chip key={tc} value={tc} data-testid={`hub-tc-${tc}`}>
            {tc}
          </Chip>
        ))}
      </ChipGroup>
    </fieldset>
  );
}
