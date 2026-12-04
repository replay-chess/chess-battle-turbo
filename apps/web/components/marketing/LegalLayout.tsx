// LegalLayout (phase-11 plan S10; board V3Legal): Terms, Privacy, Cookies and Licences on one template. Server
// component; the only island is the cookie page's "Cookie settings" button.
//
// - Document switcher: `nav aria-label="Legal documents"` with four links and `aria-current="page"` (the board's
//   tablist is wrong for links, pub §2.28).
// - Desktop, iPad landscape and 1440×900 at up to 150 % zoom (≥ 900 px wide): one viewport (`data-rc-lock`). Left the
//   switcher and the "Contents" list; right the article, which scrolls inside itself; the compact footer below.
// - iPad portrait and phones: the page scrolls (inside the shell), the contents list is a collapsible <details>, and
//   the full footer ends the page.
// - Owner content (dates, counsel's clauses) goes through OwnerContent, which renders only text the owner wrote
//   (interface check R0.11): never a bracket placeholder. A section with nothing but missing owner content is left
//   out, from the article and the contents list (2026-12-04 staging: placeholders reached the dev site).
import Link from "next/link";
import { CookieSettingsButton } from "@/components/consent/CookieSettingsButton";
import { MarketingFooter } from "@/components/marketing/Footer";
import { OwnerContent, ownerContentOf } from "@/components/marketing/OwnerContent";
import { LEGAL_NAV, type Block, type Inline, type LegalDoc, type LegalSection } from "@/content/legal/types";
import { cn } from "@/lib/utils";

const LINK = "text-cb-text underline decoration-current/25 underline-offset-3 hover:decoration-current";

function Inlines({ parts }: { parts: readonly Inline[] }) {
  return (
    <>
      {parts.map((p, i) => {
        if (typeof p === "string") return <span key={i}>{p}</span>;
        if ("text" in p) {
          const external = /^(https?:|mailto:)/.test(p.href);
          return external ? (
            <a key={i} href={p.href} className={cn(LINK, "break-words")} {...(p.href.startsWith("http") ? { rel: "noopener noreferrer", target: "_blank" } : {})}>
              {p.text}
            </a>
          ) : (
            <Link key={i} href={p.href} className={LINK}>
              {p.text}
            </Link>
          );
        }
        return <OwnerContent key={i} slot={p.owner} note={p.note} inline />;
      })}
    </>
  );
}

function BlockView({ block }: { block: Block }) {
  switch (block.kind) {
    case "p":
      return (
        <p className="m-0 mb-2.5 leading-[1.7] text-cb-text-secondary">
          <Inlines parts={block.children} />
        </p>
      );
    case "list":
      return (
        <ul className="m-0 mb-2.5 flex list-disc flex-col gap-1.5 pl-5 leading-[1.6] text-cb-text-secondary">
          {block.items.map((item, i) => (
            <li key={i}>
              <Inlines parts={item} />
            </li>
          ))}
        </ul>
      );
    case "owner":
      return <OwnerContent slot={block.slot} note={block.note} className="mb-2.5" />;
    case "table":
      return (
        <div className="relative mb-3 max-w-full overflow-x-auto border border-cb-border" role="region" aria-label={block.caption} tabIndex={0}>
          <table className="w-full border-collapse text-left text-ui">
            <caption className="sr-only">{block.caption}</caption>
            <thead>
              <tr>
                {block.head.map((h) => (
                  <th key={h} scope="col" className="border-b border-cb-border bg-cb-fill px-3 py-2 font-medium text-cb-text">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, r) => (
                <tr key={r} className="border-b border-cb-border last:border-b-0">
                  {row.map((cell, c) => (
                    <td key={c} className={cn("px-3 py-2 align-top text-cb-text-secondary", c === 0 && "font-mono text-xs text-cb-text")}>
                      <Inlines parts={[cell]} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "cookie-settings":
      return (
        <div className="mb-2.5">
          <CookieSettingsButton from="footer" />
        </div>
      );
  }
}

function DocSwitcher({ current }: { current: LegalDoc["id"] }) {
  return (
    <nav aria-label="Legal documents" className="flex flex-nowrap" data-testid="legal-switcher">
      {LEGAL_NAV.map((d) => (
        <Link
          key={d.id}
          href={d.href}
          aria-current={d.id === current ? "page" : undefined}
          className="-mb-px inline-flex min-h-11 items-center border-b-2 border-transparent px-2.5 text-ui whitespace-nowrap text-cb-text-soft no-underline hover:text-cb-text aria-[current=page]:border-cb-accent aria-[current=page]:font-medium aria-[current=page]:text-cb-text"
        >
          {d.label}
        </Link>
      ))}
    </nav>
  );
}

/** A block that shows something: anything but an owner slot the owner has not written yet. */
function blockShows(b: Block): boolean {
  return b.kind !== "owner" || ownerContentOf(b.slot, b.note) !== null;
}

/** The sections a visitor sees: a section whose blocks are all missing owner content is left out. */
export function visibleSections(doc: LegalDoc): LegalSection[] {
  return doc.sections.filter((s) => s.blocks.some(blockShows));
}

function Contents({ doc }: { doc: LegalDoc }) {
  return (
    <ol className="m-0 flex list-none flex-col p-0">
      {visibleSections(doc).map((s, i) => (
        <li key={s.id}>
          <a
            href={`#${s.id}`}
            className="flex min-h-[34px] items-center border-l border-cb-border pl-3 text-ui text-cb-text-soft no-underline hover:text-cb-text max-[899px]:min-h-11 pointer-coarse:min-h-11"
          >
            <span className="mr-1.5 inline-block min-w-[22px] font-mono">{i + 1}.</span>
            {s.title}
          </a>
        </li>
      ))}
    </ol>
  );
}

export function LegalLayout({ doc }: { doc: LegalDoc }) {
  return (
    <main
      data-rc-lock=""
      data-rc-own-footer=""
      data-testid={`legal-${doc.id}`}
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="min-h-0 flex-1 overflow-y-auto min-[900px]:overflow-hidden">
        <div className="mx-auto grid w-full max-w-[1180px] gap-x-12 px-8 pt-6 pb-4 max-sm:px-4 min-[900px]:h-full min-[900px]:grid-cols-[272px_minmax(0,720px)]">
          <div className="flex min-h-0 flex-col gap-4">
            <DocSwitcher current={doc.id} />
            <nav aria-label="Contents" className="flex flex-col max-[899px]:hidden" data-testid="legal-toc">
              <span className="mb-1.5 font-mono text-label font-medium uppercase tracking-[0.12em] text-cb-text-soft">Contents</span>
              <Contents doc={doc} />
            </nav>
            <details className="group border border-cb-border bg-cb-surface min-[900px]:hidden" data-testid="legal-toc-mobile">
              <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between px-3 font-mono text-label font-medium uppercase tracking-[0.12em] text-cb-text-soft [&::-webkit-details-marker]:hidden">
                Contents
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="transition-transform group-open:rotate-180">
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </summary>
              <nav aria-label="Contents" className="px-3 pb-2">
                <Contents doc={doc} />
              </nav>
            </details>
          </div>
          <article
            className="min-h-0 pr-2 max-[899px]:pt-6 min-[900px]:overflow-y-auto"
            data-testid="legal-article"
            tabIndex={-1}
            aria-labelledby="legal-title"
          >
            <h1 id="legal-title" className="m-0 font-serif text-[2.75rem] leading-none font-normal max-sm:text-[2.25rem]">
              {doc.title}
            </h1>
            {ownerContentOf("legal-dates", "updated") && ownerContentOf("legal-dates", "effective") ? (
              <p className="mt-2.5 mb-4 font-mono text-xs text-cb-text-soft">
                LAST UPDATED <OwnerContent slot="legal-dates" note="updated" inline /> · EFFECTIVE <OwnerContent slot="legal-dates" note="effective" inline />
              </p>
            ) : null}
            {visibleSections(doc).map((s, i) => (
              <section key={s.id} aria-labelledby={s.id}>
                <h2 id={s.id} className="mt-[22px] mb-1.5 scroll-mt-4 text-base font-medium">
                  <span className="mr-2">{i + 1}.</span>
                  {s.title}
                </h2>
                {s.blocks.filter(blockShows).map((b, j) => (
                  <BlockView key={j} block={b} />
                ))}
              </section>
            ))}
          </article>
        </div>
        <MarketingFooter className="mt-8 min-[900px]:hidden" />
      </div>
      <MarketingFooter variant="compact" className="max-[899px]:hidden" />
    </main>
  );
}

export default LegalLayout;
