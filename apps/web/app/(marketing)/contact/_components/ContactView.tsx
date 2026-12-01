// The v3 contact page body (phase-11 plan S9; board V3Contact), shared by the page (ContactPage.p11-on.tsx) and the dev
// demo route (/dev/ui/p11/contact). Server component; the form is the ContactForm island.
//
// Desktop, iPad landscape and 1440×900 up to 150 % zoom (≥ 900 px wide): one viewport (`data-rc-lock`): the details
// | the form card (`minmax(0,1fr) minmax(0,520px)`, gap 64), the compact footer. iPad portrait and phones: one column
// that scrolls (details, then the form), the full footer at the end. The email address is SUPPORT_EMAIL (plan Q5:
// hello@playchess.tech until the owner names a support address); "Manage billing" is the membership settings page
// (lib/billing/manage-billing.ts: today's billing portal until P10's Settings · Membership; pricing links the same place).
import Link from "next/link";
import { MarketingFooter } from "@/components/marketing/Footer";
import { MKT_LABEL } from "@/components/marketing/styles";
import { SUPPORT_EMAIL } from "@/lib/billing/copy";
import { MANAGE_BILLING } from "@/lib/billing/manage-billing";
import { cn } from "@/lib/utils";
import { ContactForm, type ContactFormState } from "./ContactForm";

const LINK = "text-cb-text underline decoration-current/25 underline-offset-3 hover:decoration-current";

export function ContactView({ demoState }: { demoState?: ContactFormState }) {
  return (
    <main data-rc-lock="" data-rc-own-footer="" data-testid="contact-v3" className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto min-[900px]:flex min-[900px]:flex-col min-[900px]:justify-center min-[900px]:overflow-hidden">
        <div className="mx-auto grid w-full max-w-[1180px] gap-8 px-8 pt-6 pb-5 max-sm:px-4 min-[900px]:grid-cols-[minmax(0,1fr)_minmax(0,520px)] min-[900px]:items-center min-[900px]:gap-16">
          <div className="flex flex-col gap-4">
            <h1 className="m-0 font-serif text-5xl leading-none font-normal">Contact</h1>
            <p className="m-0 max-w-[440px] text-base text-cb-text-secondary">
              Questions about your games, billing or the coach. We reply within one working day.
            </p>
            <dl className="m-0 grid grid-cols-[120px_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-sm max-sm:grid-cols-[96px_minmax(0,1fr)]">
              <dt className={cn(MKT_LABEL, "self-center")}>Email</dt>
              <dd className="m-0">
                <a href={`mailto:${SUPPORT_EMAIL}`} className={cn(LINK, "inline-flex min-h-11 items-center")}>
                  {SUPPORT_EMAIL}
                </a>
              </dd>
              <dt className={cn(MKT_LABEL, "self-center")}>Billing</dt>
              <dd className="m-0 self-center">
                Invoices and cards are in{" "}
                {MANAGE_BILLING.external ? (
                  <a href={MANAGE_BILLING.href} target="_blank" rel="noopener noreferrer" className={LINK}>
                    Manage billing
                  </a>
                ) : (
                  <Link href={MANAGE_BILLING.href} prefetch={false} className={LINK}>
                    Manage billing
                  </Link>
                )}
              </dd>
              <dt className={cn(MKT_LABEL, "self-center")}>Answers</dt>
              <dd className="m-0">
                <Link href="/help" className={cn(LINK, "inline-flex min-h-11 items-center")}>
                  Help center
                </Link>
              </dd>
            </dl>
          </div>
          <section aria-label="Contact form" className="relative border border-cb-border bg-cb-surface p-6 max-sm:p-4">
            <ContactForm demoState={demoState} />
          </section>
        </div>
        <MarketingFooter className="mt-8 min-[900px]:hidden" />
      </div>
      <MarketingFooter variant="compact" className="max-[899px]:hidden" />
    </main>
  );
}
