// OwnerContent (interface check R0.11; phase-11 plan Q5): the one slot for content only the owner can author (the
// founding story, team bios, testimonials, press quotes, the legal entity, counsel's clause text, dates). Never invented
// copy, and never a placeholder on a page: until the owner writes a slot's text into OWNER_CONTENT it renders nothing in
// EVERY build, and the pages hide the sections that would be left empty (2026-12-04 staging: /about on dev showed
// "[Founding story · …]" and "[Team member · name, role and one line]"; the dev deployment is not production, so the
// marked boxes reached visitors). The list of slots is the owner action in the WP-B hand-back (OWNER_CONTENT_SLOTS).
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

/**
 * The owner's authored text per slot (empty until the owner provides it; a `note` variant of a slot is keyed
 * `<slot>:<note>`). A slot without text renders nothing anywhere.
 */
export const OWNER_CONTENT: Readonly<Partial<Record<OwnerContentSlot | `${OwnerContentSlot}:${string}`, string>>> = {};

/** The owner's text for a slot (and note), or null while it is missing. */
export function ownerContentOf(slot: OwnerContentSlot, note?: string): string | null {
  const text = (note ? OWNER_CONTENT[`${slot}:${note}`] : undefined) ?? OWNER_CONTENT[slot];
  return text && text.trim() ? text : null;
}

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
  const text = ownerContentOf(slot, note);
  if (!text) return null;
  if (inline) return <span className={className}>{text}</span>;
  return <p className={cn("m-0", className)}>{text}</p>;
}

export default OwnerContent;
