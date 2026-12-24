// GET /api/content/legal/{id} (docs/native R28, docs/native/BACKEND-COMPLIANCE.md C4): the documents of this folder as
// the contract's plain blocks. The same functions fill the website's pages, so there is one text; ./reader.ts says
// what changes with the reader.
import type { LegalBlock, LegalContent, LegalContentId, LegalContentQuery, LegalRun } from "@repo/contracts/http/legal";
import { ownerContentOf } from "@/components/marketing/OwnerContent";
import { cookiesFor } from "./cookies";
import { DELETE_ACCOUNT } from "./delete-account";
import { licensesFor } from "./licenses";
import { privacyFor } from "./privacy";
import type { LegalReader } from "./reader";
import { termsFor } from "./terms";
import type { Block, Inline, LegalDoc } from "./types";
import { visibleSections } from "./visible";

const DOCUMENTS: Record<LegalContentId, (reader: LegalReader) => LegalDoc> = {
  terms: termsFor,
  privacy: privacyFor,
  cookies: cookiesFor,
  licenses: licensesFor,
  // One text for everybody: Google Play's page, the website and the apps.
  "delete-account": () => DELETE_ACCOUNT,
};

export function readerOf(q: LegalContentQuery): LegalReader {
  return q.audience === "web" ? "web" : (q.platform ?? "app");
}

/** The runs of a paragraph, an item or a cell: missing owner text left out, and no space left dangling after it. */
function runsOf(parts: readonly Inline[]): LegalRun[] {
  const runs: LegalRun[] = [];
  for (const p of parts) {
    if (typeof p === "string") runs.push({ text: p });
    else if ("text" in p) runs.push({ text: p.text, href: p.href });
    else {
      const text = ownerContentOf(p.owner, p.note);
      if (text) runs.push({ text });
    }
  }
  const last = runs.at(-1);
  if (last) last.text = last.text.trimEnd();
  return runs.filter((r) => r.text !== "");
}

function blockOf(b: Block): LegalBlock | null {
  switch (b.kind) {
    case "p":
      return { kind: "paragraph", runs: runsOf(b.children) };
    case "list":
      return { kind: "list", items: b.items.map(runsOf) };
    case "table":
      return { kind: "table", caption: b.caption, head: [...b.head], rows: b.rows.map((row) => row.map((cell) => runsOf([cell]))) };
    case "owner": {
      const text = ownerContentOf(b.slot, b.note);
      return text ? { kind: "paragraph", runs: [{ text }] } : null;
    }
    case "cookie-settings":
      return null; // the website's button
  }
}

export function legalContentFor(id: LegalContentId, query: LegalContentQuery): LegalContent {
  const doc = DOCUMENTS[id](readerOf(query));
  return {
    id,
    audience: query.audience,
    title: doc.title,
    description: doc.description,
    updated: ownerContentOf("legal-dates", "updated"),
    effective: ownerContentOf("legal-dates", "effective"),
    sections: visibleSections(doc).map((s) => ({ id: s.id, title: s.title, blocks: s.blocks.map(blockOf).filter((b) => b !== null) })),
  };
}
