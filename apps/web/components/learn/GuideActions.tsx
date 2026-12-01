"use client";

/**
 * The legends guide's visitor-dependent parts (phase-08 plan S12, `V3LearnLegends`): the learning path's rows and its
 * CTAs. A member's path row opens the lesson (`?from=guide`, D8-11); everyone else's opens the legend's page (the plan:
 * "to the legend page for others"). "Start with the …" is the visitor's `MemberCta` (sign-up / pricing with the
 * lesson as `redirect_url` for non-members). Telemetry: `guide_viewed` once, `guide_cta_clicked` on the CTAs.
 */
import { useEffect } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { VisitorKind } from "@/lib/auth/client-hint";
import { trackLearn } from "./learn-telemetry";
import { MemberCta } from "./MemberCta";
import { useVisitor } from "./useVisitor";

export type GuidePathRow = { slug: string; title: string; idea: string; legendSlug: string; legendShort: string; year: number; initials: string };

/** A path row's target: the lesson for members, the legend's page for everyone else (pure). */
export function pathRowHref(kind: VisitorKind, row: Pick<GuidePathRow, "slug" | "legendSlug">): string {
  return kind === "member" ? `/learn/lessons/${row.slug}?from=guide` : `/legends/${row.legendSlug}`;
}

/** The guide CTA's `guide_cta_clicked.target` for a visitor (pure). */
export function guideCtaTarget(kind: VisitorKind): "lesson" | "signup" | "pricing" {
  if (kind === "member") return "lesson";
  return kind === "out" ? "signup" : "pricing";
}

/** "Start with the Opera Game" (a title's own leading "The" is not doubled; pure). */
export function startWithLabel(title: string): string {
  return `Start with the ${title.trim().replace(/^the\s+/i, "")}`;
}

export function GuideViewed() {
  useEffect(() => {
    trackLearn("guide_viewed", { guide: "legends" });
  }, []);
  return null;
}

export function GuidePath({ rows }: { rows: GuidePathRow[] }) {
  const visitor = useVisitor();
  return (
    <ol className="m-0 list-none p-0" data-testid="guide-path">
      {rows.map((r, i) => (
        <li key={r.slug}>
          <Link
            href={pathRowHref(visitor, r)}
            prefetch={visitor === "member" ? false : undefined}
            className="flex min-h-14 items-center gap-3 border-b border-cb-border px-3.5 py-1.5 text-cb-text no-underline transition-colors last:border-b-0 hover:bg-cb-fill"
            data-testid="guide-path-row"
            data-slug={r.slug}
          >
            <span className="w-5 shrink-0 font-mono text-cb-text-soft" aria-hidden="true">
              {i + 1}
            </span>
            <span
              aria-hidden="true"
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-full border border-cb-accent bg-cb-accent font-mono text-label text-cb-accent-fg"
            >
              {r.initials}
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span>
                {r.legendShort} · {r.title}, {r.year}
              </span>
              <span className="truncate text-ui text-cb-text-soft">{r.idea}</span>
            </span>
            <ArrowRight aria-hidden="true" className="size-4 shrink-0" />
          </Link>
        </li>
      ))}
    </ol>
  );
}

export function GuideCtas({ first }: { first: Pick<GuidePathRow, "slug" | "title"> | null }) {
  return (
    <div className="flex flex-col items-start gap-1">
      {first ? (
        <MemberCta
          memberHref={`/learn/lessons/${first.slug}?from=guide`}
          memberLabel={startWithLabel(first.title)}
          labels={{ out: startWithLabel(first.title), none: startWithLabel(first.title) }}
          size="md"
          onNavigate={(kind) => {
            trackLearn("guide_cta_clicked", { guide: "legends", target: guideCtaTarget(kind) });
            if (kind !== "member") trackLearn("learn_paywall_hit", { surface: "lesson", visitor: kind });
          }}
          data-testid="guide-start"
        />
      ) : null}
      <Button asChild variant={first ? "text" : "primary"} size="md">
        <Link href="/legends" onClick={() => trackLearn("guide_cta_clicked", { guide: "legends", target: "catalogue" })} data-testid="guide-browse">
          Browse All Legends
        </Link>
      </Button>
    </div>
  );
}
