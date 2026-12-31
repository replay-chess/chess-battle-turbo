/**
 * StarRating (P8 plan S7/S8, D8-14; `V3LessonComplete`): 1–3 self-assessed stars, `role="img"` with the name
 * "2 of 3 stars". Earned stars are amber, the rest a faint outline colour; each pops in with a 200 ms stagger
 * (`animate`), not under reduced motion (learn.css). `size` 44 on the complete card; 16 for lesson cards and rows.
 * Universal, no hooks.
 */
import { cn } from "@/lib/utils";
import "./learn.css";

export const MAX_STARS = 3;

const STAR = "m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z";

export type StarRatingProps = {
  /** 0–3; out-of-range values are clamped. */
  stars: number;
  size?: number;
  animate?: boolean;
  className?: string;
  "data-testid"?: string;
};

export function starsLabel(stars: number): string {
  const n = Math.max(0, Math.min(MAX_STARS, Math.round(stars)));
  return `${n} of ${MAX_STARS} stars`;
}

export function StarRating({ stars, size = 44, animate = false, className, "data-testid": testId = "star-rating" }: StarRatingProps) {
  const n = Math.max(0, Math.min(MAX_STARS, Math.round(stars)));
  return (
    <div role="img" aria-label={starsLabel(n)} className={cn("flex gap-1.5", className)} data-testid={testId} data-stars={n}>
      {Array.from({ length: MAX_STARS }, (_, i) => (
        <span
          key={i}
          className={cn("inline-flex", animate && "rc-learn-star", i < n ? "text-amber-500" : "text-cb-text-disabled opacity-60")}
          style={animate ? { animationDelay: `${i * 200}ms` } : undefined}
          data-earned={i < n || undefined}
        >
          <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden="true">
            <path d={STAR} />
          </svg>
        </span>
      ))}
    </div>
  );
}
