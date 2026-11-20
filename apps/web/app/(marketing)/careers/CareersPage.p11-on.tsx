// `/careers` with NEXT_PUBLIC_PUBLIC_V3 ON (phase-11 plan §13.2 WP-B "restyle"; no v3 board: v3 chrome, the boards'
// type, DS tokens). A variant point: compiled in place of ./CareersPage.p11-off.tsx. Static, no client code. Today's
// fact (not hiring) and today's address (careers@playchess.tech, forwarded by Cloudflare Email Routing); any future
// roles are owner content (OwnerContent, R0.11).
import { OwnerContent } from "@/components/marketing/OwnerContent";
import { MKT_BTN_SECONDARY } from "@/components/marketing/styles";

const CAREERS_EMAIL = "careers@playchess.tech";

export function CareersPage() {
  return (
    <main className="mx-auto flex w-full max-w-[720px] flex-1 flex-col gap-5 px-8 pt-10 pb-16 max-sm:px-4" data-testid="careers-v3">
      <h1 className="m-0 font-serif text-5xl leading-none font-normal">Careers</h1>
      <p className="m-0 text-base text-cb-text-secondary">We&apos;re not hiring right now.</p>
      <p className="m-0 text-cb-text-secondary">To hear when a role opens, write to us.</p>
      <OwnerContent slot="careers-openings" />
      <div>
        <a href={`mailto:${CAREERS_EMAIL}?subject=Hiring%20updates`} className={MKT_BTN_SECONDARY}>
          {CAREERS_EMAIL}
        </a>
      </div>
    </main>
  );
}
