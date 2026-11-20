// OwnerContent (interface check R0.11; phase-11 plan Q5): the one placeholder for content only the owner can author
// (the founding story, team bios, testimonials, press quotes, the legal entity, counsel's clause text, dates). Never
// invented copy: outside production builds it draws a clearly marked neutral box that names what is missing, so the
// layout holds the space the boards give it; in a production build (`NEXT_PUBLIC_APP_ENV=production`) it renders
// nothing at all. The list of slots is the owner action in the WP-B hand-back (OWNER_CONTENT_SLOTS).
//
// Server component, no JavaScript. `inline` for a slot inside a sentence or a line (a date), block otherwise.
import { cn } from "@/lib/utils";

export const OWNER_CONTENT_SLOTS = {
  "founding-story": "Founding story · two or three sentences on who built ReplayChess and why",
  "team-member": "Team member · name, role and one line",
  "company-name": "Legal entity name",
  "legal-dates": "Last updated and effective dates",
  "legal-entity": "Who we are · the legal entity, its address and registration",
  "legal-clause": "Clause text from counsel",
  "governing-law": "Governing law and jurisdiction",
  "press-quote": "Press quote",
  "careers-openings": "Open roles",
  "community-links": "Community channels",
} as const;

export type OwnerContentSlot = keyof typeof OWNER_CONTENT_SLOTS;

/** True in a production build: owner placeholders render nothing there. */
export const OWNER_CONTENT_HIDDEN = process.env.NEXT_PUBLIC_APP_ENV === "production";

export function OwnerContent({
  slot,
  note,
  inline = false,
  className,
}: {
  slot: OwnerContentSlot;
  /** A more specific description than the slot's default (e.g. which clause). */
  note?: string;
  inline?: boolean;
  className?: string;
}) {
  if (OWNER_CONTENT_HIDDEN) return null;
  const text = `[${note ?? OWNER_CONTENT_SLOTS[slot]}]`;
  if (inline) {
    return (
      <span data-owner-content={slot} className={cn("border border-dashed border-cb-border-strong px-1 font-mono text-[0.75em] text-cb-text-soft", className)}>
        {text}
      </span>
    );
  }
  return (
    <div
      data-owner-content={slot}
      role="note"
      aria-label="Owner content placeholder"
      className={cn("border border-dashed border-cb-border-strong bg-cb-surface px-3 py-2 font-mono text-xs leading-relaxed text-cb-text-soft", className)}
    >
      {text}
    </div>
  );
}

export default OwnerContent;
