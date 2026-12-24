"use client";

// `/delete-account` with NEXT_PUBLIC_PUBLIC_V3 off: the same text (content/legal/delete-account.ts) on the pre-v3 legal
// template. The page must be public in every build (Google Play asks for it), so unlike /licenses it exists here too.
import { LegalPageLayout } from "@/app/components/LegalPageLayout";
import { LegacyPublicPage } from "@/components/marketing/LegacyPublicPage";
import { DELETE_ACCOUNT } from "@/content/legal/delete-account";
import type { Block, Inline } from "@/content/legal/types";

const LINK = "text-cb-text-secondary hover:text-cb-text underline transition-colors";

function inline(parts: readonly Inline[]) {
  return parts.map((p, i) =>
    typeof p === "string" ? (
      <span key={i}>{p}</span>
    ) : "text" in p ? (
      <a key={i} href={p.href} className={LINK}>
        {p.text}
      </a>
    ) : null,
  );
}

function block(b: Block, i: number) {
  if (b.kind === "p") return <p key={i}>{inline(b.children)}</p>;
  if (b.kind === "list") {
    return (
      <ul key={i} className="list-disc list-inside space-y-2 text-cb-text-muted">
        {b.items.map((item, j) => (
          <li key={j}>{inline(item)}</li>
        ))}
      </ul>
    );
  }
  return null;
}

const sections = DELETE_ACCOUNT.sections.map((s, i) => ({
  id: s.id,
  title: `${i + 1}. ${s.title}`,
  content: <>{s.blocks.map(block)}</>,
}));

export function DeleteAccountPage() {
  return (
    <LegacyPublicPage>
      <LegalPageLayout title={DELETE_ACCOUNT.title} lastUpdated="December 25, 2026" sections={sections} />
    </LegacyPublicPage>
  );
}
