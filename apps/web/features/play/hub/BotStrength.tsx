"use client";
// The Bot tab (phase-09 plan §4.1, §8.11): "Strength" + the mono value, a native range 400–2000 step 400 (←/→ ±400),
// the ticks and the caption. The values are P2's calibrated ladder rows (WP-J): no "not yet calibrated" note.
import { Slider } from "@/components/ui/field";
import { strengthText, strengthValueText } from "./hub-copy";
import { HUB_BOT_STEPS, type HubBotStep } from "./hub-state";

const TICKS = ["400", "800", "1200", "1600", "2000+"];

export function BotStrength({
  value,
  rating,
  onChange,
  disabled,
}: {
  value: HubBotStep;
  /** The viewer's Blitz rating when known (the "Close to your rating." clause). */
  rating: number | null;
  onChange: (v: HubBotStep) => void;
  disabled?: boolean;
}) {
  return (
    <div className="hub-col" data-testid="hub-bot">
      <div className="hub-row-between">
        <label htmlFor="hub-strength" className="hub-lbl">
          Strength
        </label>
        <span className="hub-mono hub-strong" data-testid="hub-strength-value">
          {value}
        </span>
      </div>
      <Slider
        id="hub-strength"
        min={HUB_BOT_STEPS[0]}
        max={HUB_BOT_STEPS[HUB_BOT_STEPS.length - 1]}
        step={400}
        value={value}
        disabled={disabled}
        aria-valuetext={strengthValueText(value, rating)}
        ticks={TICKS}
        data-testid="hub-strength"
        onChange={(e) => {
          const v = Number(e.currentTarget.value);
          if ((HUB_BOT_STEPS as readonly number[]).includes(v)) onChange(v as HubBotStep);
        }}
      />
      <p className="hub-caption" data-testid="hub-strength-caption">
        {strengthText(value, rating)}
      </p>
    </div>
  );
}
