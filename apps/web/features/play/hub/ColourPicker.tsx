"use client";
// "Colour" (phase-09 plan §4.1): White / Random / Black. Each tab keeps its own choice (owner decision D10 defaults).
import { Segmented } from "@/components/ui/segmented";
import type { HubColor } from "./hub-state";

const ITEMS: { value: HubColor; label: string }[] = [
  { value: "white", label: "White" },
  { value: "random", label: "Random" },
  { value: "black", label: "Black" },
];

export function ColourPicker({ value, onChange, disabled }: { value: HubColor; onChange: (c: HubColor) => void; disabled?: boolean }) {
  return (
    <fieldset className="hub-fs" data-testid="hub-colour">
      <legend className="hub-lbl hub-legend">Colour</legend>
      <Segmented value={value} onValueChange={onChange} items={ITEMS} aria-label="Colour" fill disabled={disabled} data-testid="hub-colour-group" />
    </fieldset>
  );
}
