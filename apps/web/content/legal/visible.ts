// What a reader sees of a legal document: an owner slot without its text shows nothing, and a section made of nothing
// else is left out (components/marketing/OwnerContent.tsx). The pages (LegalLayout) and the JSON (./api.ts) share it.
import { ownerContentOf } from "@/components/marketing/OwnerContent";
import type { Block, LegalDoc, LegalSection } from "./types";

/** A block that shows something: anything but an owner slot the owner has not written yet. */
export function blockShows(b: Block): boolean {
  return b.kind !== "owner" || ownerContentOf(b.slot, b.note) !== null;
}

/** The sections a visitor sees: a section whose blocks are all missing owner content is left out. */
export function visibleSections(doc: LegalDoc): LegalSection[] {
  return doc.sections.filter((s) => s.blocks.some(blockShows));
}
