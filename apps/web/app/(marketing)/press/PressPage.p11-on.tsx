// `/press` with NEXT_PUBLIC_PUBLIC_V3 ON (phase-11 plan §13.2 WP-B "restyle"; no v3 board: the page uses the v3
// marketing chrome, the boards' type and the DS tokens). A variant point: compiled in place of ./PressPage.p11-off.tsx.
// Static. The facts are the product's today, from their sources (catalog prices, the trial, the repository's MIT
// licence, the founder already named in the root JSON-LD); the old "Free · Player plan" line is gone (no free plan).
// Press quotes are owner content (OwnerContent, R0.11). The directory badges live here now (lazy images).
import { OwnerContent, ownerContentOf } from "@/components/marketing/OwnerContent";
import { MKT_LABEL } from "@/components/marketing/styles";
import { SUPPORT_EMAIL } from "@/lib/billing/copy";
import { BILLING_PLANS, LIFETIME_PRODUCT, formatPrice } from "@/lib/billing/plans";
import { TRIAL_DAYS } from "@/lib/billing/trial-rules";
import { BASE_URL, safeJsonLd } from "@/lib/seo";
import { cn } from "@/lib/utils";
import { CopyText } from "./_components/CopyText";
import { DirectoryBadges } from "./_components/DirectoryBadges";

const PRICE = `${formatPrice(BILLING_PLANS.monthly.priceCents)} a month or ${formatPrice(BILLING_PLANS.yearly.priceCents)} a year, ${TRIAL_DAYS}-day free trial; or ${formatPrice(LIFETIME_PRODUCT.priceCents)} once for lifetime access`;

const FACTS = [
  { label: "Name", value: "ReplayChess" },
  { label: "Website", value: BASE_URL },
  { label: "What it is", value: "Chess coaching built from your own games" },
  { label: "Pricing", value: PRICE },
  { label: "Founded", value: "2026" },
  { label: "Founder", value: "Rohit Pandit" },
  { label: "Source", value: "Open source, MIT · github.com/replay-chess/chess-battle-turbo" },
  { label: "Press contact", value: SUPPORT_EMAIL },
] as const;

const BOILERPLATE =
  "ReplayChess is a chess coach for players who want to stop losing the same way twice. It analyses your Chess.com games, finds the mistakes you keep making, explains them in plain words and turns them into puzzles you practise until they stick.";

const ASSETS = [
  { name: "Logo (PNG)", path: "/chess-logo-bnw.png", note: "Square knight mark. Use on any background." },
  { name: "App icon 512×512", path: "/icons/icon-512x512.png", note: "Also at 384, 192, 144, 128, 96, 72, 48, 32 and 16 px under /icons/." },
  { name: "Social image 1200×630", path: "/og-image.jpg", note: "Open Graph and Twitter card image." },
] as const;

const pressJsonLd = {
  "@context": "https://schema.org",
  "@type": "WebPage",
  "@id": `${BASE_URL}/press`,
  url: `${BASE_URL}/press`,
  name: "ReplayChess Press Kit",
  publisher: { "@id": `${BASE_URL}/#organization` },
};

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-3 border-t border-cb-border pt-6" aria-labelledby={`press-${title.toLowerCase().replace(/\s+/g, "-")}`}>
      <h2 id={`press-${title.toLowerCase().replace(/\s+/g, "-")}`} className={cn(MKT_LABEL, "m-0")}>
        {title}
      </h2>
      {children}
    </section>
  );
}

export function PressPage() {
  return (
    <main className="mx-auto flex w-full max-w-[880px] flex-1 flex-col gap-8 px-8 pt-8 pb-14 max-sm:px-4" data-testid="press-v3">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJsonLd(pressJsonLd) }} />
      <div className="flex flex-col gap-3">
        <h1 className="m-0 font-serif text-5xl leading-none font-normal">Press Kit</h1>
        <p className="m-0 max-w-[600px] text-base text-cb-text-secondary">Facts, boilerplate and logos for writing about ReplayChess.</p>
      </div>
      <Section title="Facts">
        <dl className="m-0 grid grid-cols-[160px_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm max-sm:grid-cols-1 max-sm:gap-y-0.5">
          {FACTS.map((f) => (
            <div key={f.label} className="contents">
              <dt className="text-cb-text-soft max-sm:mt-2">{f.label}</dt>
              <dd className="m-0 break-words">{f.value}</dd>
            </div>
          ))}
        </dl>
      </Section>
      <Section title="Boilerplate">
        <p className="m-0 text-cb-text-secondary">{BOILERPLATE}</p>
        <div>
          <CopyText text={BOILERPLATE} />
        </div>
      </Section>
      <Section title="Logos and images">
        <ul className="m-0 grid list-none grid-cols-3 gap-3 p-0 max-sm:grid-cols-1">
          {ASSETS.map((a) => (
            <li key={a.path} className="flex flex-col gap-1 border border-cb-border bg-cb-surface p-3.5">
              <a href={a.path} download className="inline-flex min-h-11 items-center font-medium text-cb-text underline decoration-current/25 underline-offset-3">
                {a.name}
              </a>
              <span className="text-ui text-cb-text-secondary">{a.note}</span>
            </li>
          ))}
        </ul>
      </Section>
      {ownerContentOf("press-quote") ? (
        <Section title="Quotes">
          <OwnerContent slot="press-quote" />
        </Section>
      ) : null}
      <Section title="Listed on">
        <DirectoryBadges />
      </Section>
    </main>
  );
}
