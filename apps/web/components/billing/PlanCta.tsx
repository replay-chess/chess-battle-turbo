// PlanCta (phase-11 plan S2/S4 `PlanCta`; boards V3Pricing `.btn-p` with the arrow, V3iPhonePricing bottom bar): the
// plan's call to action, as a link (sign-up, onboarding, Manage Billing) or a button (checkout). While a checkout
// starts it reads "Opening secure checkout…" with a spinner and stays the same size. No hooks: usable from the static
// landing (server) and the pricing island (client) alike; the caller owns what a click does.
import Link from "next/link";
import { cn } from "@/lib/utils";

export const CTA_PENDING_LABEL = "Opening secure checkout…";

const BASE =
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-none text-sm no-underline transition-colors duration-150 [-webkit-tap-highlight-color:transparent] [&_svg]:size-4 [&_svg]:shrink-0 cursor-pointer disabled:cursor-not-allowed aria-disabled:cursor-not-allowed";
const VARIANT = {
  primary: "bg-cb-accent px-4.5 font-medium text-cb-accent-fg hover:bg-cb-accent-hover hover:text-cb-accent-fg disabled:bg-cb-accent/35 aria-disabled:bg-cb-accent/35",
  secondary: "border border-cb-border-strong bg-cb-surface px-3.5 text-cb-text hover:bg-cb-fill hover:text-cb-text",
} as const;
const SIZE = { md: "min-h-11", lg: "min-h-12", hero: "min-h-[3.25rem] px-6.5 text-[0.8125rem] font-semibold uppercase tracking-[0.1em]" } as const;

function Arrow({ external }: { external?: boolean }) {
  return external ? (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M7 17 17 7M8 7h9v9" />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  );
}

export type PlanCtaProps = {
  children: React.ReactNode;
  /** A link CTA (sign-up, onboarding, Manage Billing). */
  href?: string;
  /** A button CTA (checkout). */
  onClick?: () => void;
  /** Checkout starting: spinner + "Opening secure checkout…", disabled. */
  pending?: boolean;
  disabled?: boolean;
  variant?: keyof typeof VARIANT;
  size?: keyof typeof SIZE;
  block?: boolean;
  /** The arrow after the label: `forward` (default), `external` (Manage Billing), none. */
  icon?: "forward" | "external" | "none";
  /** Links into provider pages (sign-up, onboarding) are not prefetched from static pages (D2). */
  prefetch?: false;
  onPointerEnter?: () => void;
  className?: string;
  "data-testid"?: string;
};

export function PlanCta({
  children,
  href,
  onClick,
  pending = false,
  disabled = false,
  variant = "primary",
  size = "md",
  block = false,
  icon = "forward",
  prefetch,
  onPointerEnter,
  className,
  "data-testid": testId,
}: PlanCtaProps) {
  const cls = cn(BASE, VARIANT[variant], SIZE[size], block && "w-full", className);
  const body = pending ? (
    <>
      <span
        aria-hidden="true"
        className="inline-block size-3.5 shrink-0 rounded-full border-2 border-current border-r-transparent animate-rc-spin motion-reduce:animate-none"
      />
      {CTA_PENDING_LABEL}
    </>
  ) : (
    <>
      {children}
      {icon === "none" ? null : <Arrow external={icon === "external"} />}
    </>
  );
  // An API route (today's billing portal, lib/billing/manage-billing.ts) is a document navigation in a new tab, never a
  // client-side Link (which would ask the route for an RSC payload).
  if (href && !pending && href.startsWith("/api/")) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className={cls} data-testid={testId} onPointerEnter={onPointerEnter}>
        {body}
      </a>
    );
  }
  if (href && !pending) {
    return (
      <Link href={href} prefetch={prefetch} className={cls} data-testid={testId} onPointerEnter={onPointerEnter}>
        {body}
      </Link>
    );
  }
  return (
    <button
      type="button"
      className={cls}
      onClick={onClick}
      disabled={disabled || pending}
      aria-busy={pending || undefined}
      data-testid={testId}
      onPointerEnter={onPointerEnter}
    >
      {body}
    </button>
  );
}
