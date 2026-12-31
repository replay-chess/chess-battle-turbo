"use client";

// PlanToggle (phase-11 plan S2 `PlanToggle`; boards V3Pricing, V3iPhonePricing, V3iPadPricing `.seg`): Monthly /
// Yearly −17% (YEARLY_SAVING_LABEL, from the catalogue), the kit's Segmented (a radio group: the arrow keys move and select, Tab enters at the selection) labelled
// "Billing period". The pricing page writes the choice to `?plan=` with history.replaceState (no RSC request).
import { Segmented } from "@/components/ui/segmented";
import { YEARLY_SAVING_LABEL } from "@/lib/billing/copy";
import type { PlanKey } from "@/lib/billing/plans";

const ITEMS = [
  { value: "monthly" as const, label: "Monthly" },
  {
    value: "yearly" as const,
    label: (
      <>
        Yearly <span className="font-mono text-[0.6875rem]">{YEARLY_SAVING_LABEL}</span>
      </>
    ),
  },
];

export type PlanToggleProps = {
  value: PlanKey;
  onValueChange: (plan: PlanKey) => void;
  disabled?: boolean;
  className?: string;
};

export function PlanToggle({ value, onValueChange, disabled, className }: PlanToggleProps) {
  return (
    <Segmented<PlanKey>
      aria-label="Billing period"
      value={value}
      onValueChange={onValueChange}
      items={ITEMS}
      disabled={disabled}
      className={className}
      data-testid="plan-toggle"
    />
  );
}
