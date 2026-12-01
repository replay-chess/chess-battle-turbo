// `/community` with NEXT_PUBLIC_PUBLIC_V3 ON (phase-11 plan §13.2 WP-B "restyle"; no v3 board: v3 chrome, the boards'
// type, DS tokens). A variant point: compiled in place of ./CommunityPage.p11-off.tsx. Static, no client code. Today's
// channels (the founder's X account, the blog, the trial) with the trial from lib/billing; further channels are owner
// content (OwnerContent, R0.11).
import Link from "next/link";
import { OwnerContent } from "@/components/marketing/OwnerContent";
import { MKT_LABEL } from "@/components/marketing/styles";
import { TRIAL_DAYS } from "@/lib/billing/trial-rules";

const CHANNELS = [
  { title: "Follow the build", body: "Rohit shares product notes, chess ideas and ReplayChess progress on X.", href: "https://x.com/anaestheticdev", label: "Follow on X", external: true },
  { title: "Read the blog", body: "Legend games explained, openings and training ideas.", href: "/blog", label: "Browse Posts", external: false },
  {
    title: "Start your free trial",
    body: `Try every coaching feature free for ${TRIAL_DAYS} days. Cancel any time before day ${TRIAL_DAYS + 1} and you won't be charged.`,
    href: "/pricing",
    label: "Start Free Trial",
    external: false,
  },
] as const;

const LINK = "inline-flex min-h-11 items-center text-sm text-cb-text underline decoration-current/25 underline-offset-3 hover:decoration-current";

export function CommunityPage() {
  return (
    <main className="mx-auto flex w-full max-w-[1000px] flex-1 flex-col gap-7 px-8 pt-10 pb-16 max-sm:px-4" data-testid="community-v3">
      <div className="flex flex-col gap-3">
        <h1 className="m-0 font-serif text-5xl leading-none font-normal">Community</h1>
        <p className="m-0 max-w-[560px] text-base text-cb-text-secondary">Where to follow ReplayChess, read about chess and tell us what to build next.</p>
      </div>
      <ul className="m-0 grid list-none grid-cols-3 gap-3 p-0 max-[56.25rem]:grid-cols-1">
        {CHANNELS.map((c) => (
          <li key={c.title} className="flex flex-col gap-2 border border-cb-border bg-cb-surface p-[18px]">
            <span className={MKT_LABEL}>{c.title}</span>
            <p className="m-0 flex-auto text-cb-text-secondary">{c.body}</p>
            {c.external ? (
              <a href={c.href} target="_blank" rel="noopener noreferrer" className={LINK}>
                {c.label}
              </a>
            ) : (
              <Link href={c.href} prefetch={c.href === "/pricing" ? false : undefined} className={LINK}>
                {c.label}
              </Link>
            )}
          </li>
        ))}
      </ul>
      <OwnerContent slot="community-links" />
      <p className="m-0 text-cb-text-secondary">
        Found a bug or have an idea? Use the{" "}
        <Link href="/contact?topic=bug" className="text-cb-text underline decoration-current/25 underline-offset-3">
          contact form
        </Link>
        .
      </p>
    </main>
  );
}
