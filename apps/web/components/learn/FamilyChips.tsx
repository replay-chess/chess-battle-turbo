/**
 * FamilyChips (P8 plan S9): the ECO family filter of the openings catalogue, `role="group" aria-label="ECO family"`.
 * The chips are **links** (All → /openings, "C · Open" → /openings/eco/c), so the active one carries
 * `aria-current="page"` instead of the board's `aria-pressed`. 40 px chips with a 44 px hit area (`tap-target`).
 * Universal, no hooks.
 */
import Link from "next/link";
import type { Letter } from "@repo/contracts/http/catalog";
import { cn } from "@/lib/utils";

export const ECO_FAMILIES: readonly { letter: Letter; label: string }[] = [
  { letter: "a", label: "A · Flank" },
  { letter: "b", label: "B · Semi-open" },
  { letter: "c", label: "C · Open" },
  { letter: "d", label: "D · Closed" },
  { letter: "e", label: "E · Indian" },
];

export const familyHref = (letter: Letter | null) => (letter ? `/openings/eco/${letter}` : "/openings");

const CHIP =
  "tap-target inline-flex min-h-10 shrink-0 items-center gap-1.5 border border-cb-border-strong bg-cb-surface px-3.5 text-sm whitespace-nowrap text-cb-text no-underline transition-colors hover:bg-cb-fill aria-[current=page]:border-cb-accent aria-[current=page]:bg-cb-accent aria-[current=page]:text-cb-accent-fg";

export function FamilyChips({ current, className }: { current: Letter | null; className?: string }) {
  return (
    <div role="group" aria-label="ECO family" className={cn("flex flex-wrap gap-1.5", className)} data-testid="family-chips">
      <Link href={familyHref(null)} aria-current={current === null ? "page" : undefined} className={CHIP} data-testid="family-chip-all">
        All
      </Link>
      {ECO_FAMILIES.map((f) => (
        <Link
          key={f.letter}
          href={familyHref(f.letter)}
          aria-current={current === f.letter ? "page" : undefined}
          className={CHIP}
          data-testid={`family-chip-${f.letter}`}
        >
          {f.label}
        </Link>
      ))}
    </div>
  );
}
