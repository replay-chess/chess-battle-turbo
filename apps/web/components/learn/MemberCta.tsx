"use client";

/**
 * MemberCta (P8 plan §4 "Visitor kinds", D8-18, D8-21): the one call to action of a public Learn page, whose label
 * and target depend on who is looking.
 *
 * | Visitor  | Label                               | Href                                                        |
 * |----------|-------------------------------------|-------------------------------------------------------------|
 * | `out`    | "Start 7-day Free Trial"            | `SIGN_UP_PATH?redirect_url=<returnTo>`                      |
 * | `none`   | "Start 7-day Free Trial"            | `/pricing?reason=required&redirect_url=<returnTo>`          |
 * | `lapsed` | "Renew · $4.99/month" (BILLING_PLANS) | `/pricing?reason=ended&redirect_url=<returnTo>`           |
 * | `member` | `memberLabel` ("Play vs Bot", "Play as Morphy", "Play This Position") | `memberHref`             |
 *
 * The static HTML is always the `out` variant (useVisitor's server snapshot). After hydration the label and href swap
 * **inside a box of identical size**: all four labels sit in one grid cell, only the current one visible, the others
 * `invisible` + `aria-hidden` (the Button `loadingLabel` technique), so the button is as wide as its longest label in
 * every variant and nothing shifts. MemberCta.test.ts checks the markup; the /dev/ui spec diffs the boxes.
 *
 * Links use `prefetch={false}`: a prefetch of `/play/legend/<slug>` would compute the resume redirect for nothing
 * (plan S14).
 */
import Link from "next/link";
import { BILLING_PLANS, formatPrice } from "@/lib/billing/plans";
import { TRIAL_DAYS } from "@/lib/billing/trial-rules";
import { VISITOR_KINDS, type VisitorKind } from "@/lib/auth/client-hint";
import { SIGN_UP_PATH } from "@/lib/auth/sign-up-path";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useVisitor } from "./useVisitor";

/**
 * Where a signed-out visitor starts a trial (plan §1.2 step 3): `/sign-up` (P11's page) in builds with the v3 public
 * site, else Clerk's `/sign-in` page, which offers sign-up (lib/auth/sign-up-path.ts). It was a fixed "/sign-in"
 * that P11 never switched, so "Start 7-day Free Trial" opened the sign-in form on dev (staging pass 8-9-11 M4).
 */
export { SIGN_UP_PATH };

export const TRIAL_CTA_LABEL = `Start ${TRIAL_DAYS}-day Free Trial`;
export const RENEW_CTA_LABEL = `Renew · ${formatPrice(BILLING_PLANS.monthly.priceCents)}/month`;

export interface CtaTarget {
  label: string;
  href: string;
}

export interface CtaSpec {
  memberHref: string;
  memberLabel: string;
  /** The page a non-member returns to after sign-up or checkout; default `memberHref`. */
  returnTo?: string;
  /** Per-visitor label overrides (S6: "Start Your 7-day Free Trial to Play"). */
  labels?: Partial<Record<VisitorKind, string>>;
}

/** Label and href for one visitor kind (pure). */
export function ctaTarget(kind: VisitorKind, spec: CtaSpec): CtaTarget {
  const back = encodeURIComponent(spec.returnTo ?? spec.memberHref);
  const label = spec.labels?.[kind];
  switch (kind) {
    case "member":
      return { label: label ?? spec.memberLabel, href: spec.memberHref };
    case "lapsed":
      return { label: label ?? RENEW_CTA_LABEL, href: `/pricing?reason=ended&redirect_url=${back}` };
    case "none":
      return { label: label ?? TRIAL_CTA_LABEL, href: `/pricing?reason=required&redirect_url=${back}` };
    default:
      return { label: label ?? TRIAL_CTA_LABEL, href: `${SIGN_UP_PATH}?redirect_url=${back}` };
  }
}

export type MemberCtaProps = CtaSpec & {
  /** Default primary. */
  variant?: "primary" | "secondary";
  /** Default lg (48 px, the boards' `.btn-p`). */
  size?: "md" | "lg";
  block?: boolean;
  /** Forces a visitor kind (the /dev/ui gallery); default: useVisitor(). */
  visitor?: VisitorKind;
  iconEnd?: React.ReactNode;
  /** Called with the visitor kind on click (telemetry, e.g. `learn_paywall_hit` for non-members). */
  onNavigate?: (kind: VisitorKind) => void;
  /** Focus/hover hooks (EnginePrefetch wraps the CTA instead; these are for callers that need them directly). */
  onPointerEnter?: () => void;
  onFocus?: () => void;
  className?: string;
  "data-testid"?: string;
};

export function MemberCta({
  variant = "primary",
  size = "lg",
  block,
  visitor,
  iconEnd,
  onNavigate,
  onPointerEnter,
  onFocus,
  className,
  "data-testid": testId = "member-cta",
  ...spec
}: MemberCtaProps) {
  const detected = useVisitor();
  const kind = visitor ?? detected;
  const target = ctaTarget(kind, spec);
  return (
    <Button asChild variant={variant} size={size} block={block} iconEnd={iconEnd} className={className}>
      <Link
        href={target.href}
        prefetch={false}
        data-testid={testId}
        data-visitor={kind}
        onClick={onNavigate ? () => onNavigate(kind) : undefined}
        onPointerEnter={onPointerEnter}
        onFocus={onFocus}
      >
        <span className="inline-grid">
          {VISITOR_KINDS.map((k) => (
            <span
              key={k}
              className={cn("[grid-area:1/1] text-center", k !== kind && "invisible")}
              aria-hidden={k !== kind ? true : undefined}
              data-cta-label={k}
            >
              {ctaTarget(k, spec).label}
            </span>
          ))}
        </span>
      </Link>
    </Button>
  );
}
