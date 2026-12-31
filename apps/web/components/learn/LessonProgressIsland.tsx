"use client";

/**
 * The legend page's client islands (phase-08 plan S6, `V3LegendDetail`; §5.3 S6; D8-18, D8-21):
 *
 * - `LessonProgressIsland`: "Lessons with Morphy · 2 of 5". For a member (by the cookie hint) it reads `LRN-1`
 *   (`GET /api/learn/progress?legend=<slug>`, `qk.learn.progress("legend:<slug>")`, private, 5 min) after making sure
 *   the session cookie is fresh (`ensureFreshSession`, the headless clerk-js only when it expired). While it loads, a
 *   skeleton pill of the same width holds the place. When the session cannot be refreshed or `LRN-1` fails (also while
 *   `learn-v3` is off: 404), the pill is hidden **silently**: the query function never throws, so no global reaction
 *   (toast, session modal, paywall redirect) can fire on a public page. The button still links to the next (member)
 *   or first lesson; non-members get the visitor table's sign-up / pricing target with the lesson as `redirect_url`.
 * - `LegendPlayCta`: "Play as Morphy" / "Play This Position" (living legend) and the rows' "Play", with telemetry.
 * - `LegendLessons`: the "Famous games" rows (published lessons), whose hrefs depend on the visitor.
 * - `LegendViewed`: `legend_viewed` once per view.
 */
import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { learnPaths } from "@/lib/api/endpoints-learn";
import { api } from "@/lib/api/client";
import { learnKeys } from "@/lib/api/keys/learn";
import { ensureFreshSession } from "@/lib/auth/fresh-token";
import type { VisitorKind } from "@/lib/auth/client-hint";
import type { LessonProgressSummary } from "@repo/contracts/http/learn";
import Link from "next/link";
import { FamousGameCard } from "./FamousGameCard";
import { trackCtaClick, trackLearn, visitorNow } from "./learn-telemetry";
import { ctaTarget, MemberCta } from "./MemberCta";
import { useVisitor } from "./useVisitor";

import {
  HERO_NON_MEMBER_LABELS,
  memberLessonHref,
  pickLegendProgress,
  playAsLabel,
  progressPill,
  type LegendProgress,
} from "./legend-detail-view";

export { HERO_NON_MEMBER_LABELS, memberLessonHref, pickLegendProgress, playAsLabel, progressPill, type LegendProgress };

/** The lessons button's target for a visitor kind (the plan's visitor table, lesson column). */
export function lessonsTarget(kind: VisitorKind, firstLessonSlug: string, progress: LegendProgress | null): string {
  const memberHref = memberLessonHref(firstLessonSlug, progress);
  return kind === "member" ? memberHref : ctaTarget(kind, { memberHref, memberLabel: "" }).href;
}


// ── LRN-1 ────────────────────────────────────────────────────────────────────────────────────────────────────────

// The cache entry `qk.learn.progress("legend:<slug>")` holds LRN-1's LessonProgressSummary as the plan (§5.2) and the
// lesson player (mergeProgress) expect; the island picks its legend's row with `select`.
async function fetchLegendProgress(legendSlug: string, signal: AbortSignal): Promise<LessonProgressSummary | null> {
  try {
    if ((await ensureFreshSession()) === "unavailable") return null;
    const { data } = await api(learnPaths.learnProgress, { query: { legend: legendSlug }, signal, timeoutMs: 8_000 });
    // No zod on a public page: the shape is checked here and each row by pickLegendProgress.
    return Array.isArray((data as { legends?: unknown } | null)?.legends) ? (data as LessonProgressSummary) : null;
  } catch {
    return null; // S6 "island unavailable": hidden, never a toast on a public page
  }
}

// ── components ───────────────────────────────────────────────────────────────────────────────────────────────────

export type LessonProgressIslandProps = {
  legendSlug: string;
  /** "Morphy". */
  legendShort: string;
  /** The legend's first published lesson (by `legendOrder`). */
  firstLessonSlug: string;
};

export function LessonProgressIsland({ legendSlug, legendShort, firstLessonSlug }: LessonProgressIslandProps) {
  const visitor = useVisitor();
  const member = visitor === "member";
  const progress = useQuery({
    queryKey: learnKeys.learn.progress(`legend:${legendSlug}`),
    queryFn: ({ signal }) => fetchLegendProgress(legendSlug, signal),
    select: (summary: LessonProgressSummary | null): LegendProgress | null => (summary ? pickLegendProgress(summary, legendSlug) : null),
    enabled: member,
    staleTime: 5 * 60_000,
    retry: false,
    meta: { silent: true, paywall: "inline", errorUi: "inline" },
  });
  const data = member ? (progress.data ?? null) : null;
  const loading = member && progress.isPending;
  const href = lessonsTarget(visitor, firstLessonSlug, data);
  return (
    <Button asChild variant="secondary" size="lg">
      <Link
        href={href}
        prefetch={false}
        onClick={() => {
          const kind = visitorNow();
          if (kind !== "member") trackLearn("learn_paywall_hit", { surface: "lesson", visitor: kind });
        }}
        data-testid="lesson-progress-island"
        data-state={loading ? "loading" : data ? "ready" : "hidden"}
      >
        <span>Lessons with {legendShort}</span>
        {loading ? (
          <Skeleton className="inline-block h-3.5 w-[3.25rem]" data-testid="lesson-progress-pill-loading" />
        ) : data ? (
          <span className="-ml-1.5" data-testid="lesson-progress-pill">
            {progressPill(data)}
          </span>
        ) : null}
      </Link>
    </Button>
  );
}

export type LegendPlayCtaProps = {
  /** The position slug to play. */
  slug: string;
  legendSlug: string;
  label: string;
  /** The hero CTA (primary, lg, the S6 trial labels) or a row's "Play" (secondary, md, the visitor table's labels). */
  kind: "hero" | "row";
  "data-testid"?: string;
};

export function LegendPlayCta({ slug, legendSlug, label, kind, "data-testid": testId }: LegendPlayCtaProps) {
  const hero = kind === "hero";
  return (
    <MemberCta
      memberHref={`/play/legend/${slug}?entry=legend`}
      memberLabel={label}
      // A row's "Play" is a Play CTA too: non-members get the visitor table's labels (plan §4 "Visitor kinds", §1.2
      // step 3: every Play button says "Start 7-day Free Trial"), the hero its longer S6 wording.
      labels={hero ? HERO_NON_MEMBER_LABELS : undefined}
      variant={hero ? "primary" : "secondary"}
      size={hero ? "lg" : "md"}
      onNavigate={(v) => trackCtaClick("legend_detail", "play", legendSlug, v)}
      data-testid={testId ?? (hero ? "legend-play" : "legend-row-play")}
    />
  );
}

export type LegendLessonRow = { slug: string; title: string; sub: string; fen: string; orient: "w" | "b" };

export function LegendLessons({ lessons }: { lessons: LegendLessonRow[] }) {
  const visitor = useVisitor();
  return (
    <>
      {lessons.map((l) => {
        const memberHref = `/learn/lessons/${l.slug}?from=legend`;
        const href = visitor === "member" ? memberHref : ctaTarget(visitor, { memberHref, memberLabel: "" }).href;
        // Plan S6: each famous game shows a 120 px MiniBoard at the lesson's start position.
        return <FamousGameCard key={l.slug} href={href} title={l.title} sub={l.sub} fen={l.fen} orientation={l.orient} boardSize={120} />;
      })}
    </>
  );
}

export function LegendViewed(props: { slug: string; lessonsCount: number; positionsCount: number; living: boolean }) {
  const { slug, lessonsCount, positionsCount, living } = props;
  useEffect(() => {
    trackLearn("legend_viewed", {
      slug,
      visitor: visitorNow(),
      lessons_count: Math.min(50, lessonsCount),
      positions_count: Math.min(500, positionsCount),
      living,
    });
  }, [slug, lessonsCount, positionsCount, living]);
  return null;
}
