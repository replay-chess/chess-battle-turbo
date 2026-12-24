// The legal documents' shape (phase-11 plan S10: typed sections `{ id, title, body: Block[] }`), rendered by
// components/marketing/LegalLayout.tsx. Plain data, server-side only.
import type { OwnerContentSlot } from "@/components/marketing/OwnerContent";

/** A run of text, a link, or an owner placeholder inside a paragraph or a list item. */
export type Inline = string | { text: string; href: string } | { owner: OwnerContentSlot; note?: string };

export type Block =
  | { kind: "p"; children: readonly Inline[] }
  | { kind: "list"; items: readonly (readonly Inline[])[] }
  /** A block placeholder for text only the owner (or counsel) can write. */
  | { kind: "owner"; slot: OwnerContentSlot; note?: string }
  | { kind: "table"; caption: string; head: readonly string[]; rows: readonly (readonly Inline[])[] }
  /** The "Cookie settings" button (renders only with NEXT_PUBLIC_CONSENT_BAR on). */
  | { kind: "cookie-settings" };

export type LegalSection = { id: string; title: string; blocks: readonly Block[] };

export const LEGAL_DOC_IDS = ["terms", "privacy", "cookies", "licenses"] as const;
export type LegalDocId = (typeof LEGAL_DOC_IDS)[number];

export type LegalDoc = {
  /** `delete-account` (docs/native 12 §8) uses the same template but is not in the documents' switcher. */
  id: LegalDocId | "delete-account";
  /** The h1 (V3Legal: "Terms of Service", "Privacy Policy", "Cookie Policy"). */
  title: string;
  /** The switcher label. */
  label: string;
  href: `/${string}`;
  description: string;
  sections: readonly LegalSection[];
};

/** Every legal page's switcher, in the board's order plus Licences (D24). */
export const LEGAL_NAV: readonly { id: LegalDocId; label: string; href: `/${string}` }[] = [
  { id: "terms", label: "Terms", href: "/terms" },
  { id: "privacy", label: "Privacy", href: "/privacy" },
  { id: "cookies", label: "Cookies", href: "/cookies" },
  { id: "licenses", label: "Licences", href: "/licenses" },
];

/** Plain text of inlines (tests, search). Owner slots read as their bracketed note. */
export function inlineText(parts: readonly Inline[]): string {
  return parts
    .map((p) => (typeof p === "string" ? p : "text" in p ? p.text : `[${p.note ?? p.owner}]`))
    .join("");
}

export function sectionText(section: LegalSection): string {
  return section.blocks
    .map((b) => {
      if (b.kind === "p") return inlineText(b.children);
      if (b.kind === "list") return b.items.map(inlineText).join("\n");
      if (b.kind === "table") return [b.head.join(" | "), ...b.rows.map((r) => r.map((c) => inlineText([c])).join(" | "))].join("\n");
      return "";
    })
    .join("\n");
}
