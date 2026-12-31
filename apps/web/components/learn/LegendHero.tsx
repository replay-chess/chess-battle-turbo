/**
 * LegendHero (P8 plan S6, `V3LegendDetail` left column): portrait or initials (72 px, with the credit when there is
 * a licensed portrait), the h1, "1837–1884 · New Orleans · Romantic era · Attack", the bio (hidden when the catalogue
 * has none: no invented copy, interface-check §7.5), the CTA row (a slot: `MemberCta` "Play as Morphy" / "Play This
 * Position" and the `LessonProgressIsland`) and the tags line "12 positions · 5 lessons · Themes: …". Universal.
 */
import { Tag } from "@/components/ui/tag";
import { cn } from "@/lib/utils";
import { ERA_LABEL, plural } from "./legend-format";
import { Portrait, type PortraitData } from "./Portrait";
import type { EraKey } from "@repo/contracts/http/catalog";

export type LegendHeroProps = {
  name: string;
  initials: string;
  portrait: PortraitData;
  years: string;
  birthPlace?: string | null;
  eraKey: EraKey | null;
  style: string | null;
  bio?: string | null;
  positionsCount: number;
  lessonsCount: number;
  themes?: readonly string[];
  /** The CTA row (MemberCta, LessonProgressIsland). */
  actions?: React.ReactNode;
  className?: string;
};

export function LegendHero({
  name,
  initials,
  portrait,
  years,
  birthPlace,
  eraKey,
  style,
  bio,
  positionsCount,
  lessonsCount,
  themes = [],
  actions,
  className,
}: LegendHeroProps) {
  const meta = [years, birthPlace, eraKey ? `${ERA_LABEL[eraKey]} era` : null, style].filter((s): s is string => !!s && s.trim() !== "");
  return (
    <section className={cn("flex flex-col gap-4", className)} aria-labelledby="legend-hero-name" data-testid="legend-hero">
      <div className="flex items-center gap-4">
        <Portrait name={name} initials={initials} portrait={portrait} size={72} priority caption={!!portrait} />
        <div className="flex min-w-0 flex-col gap-0.5">
          <h1 id="legend-hero-name" className="m-0 font-serif text-title font-normal">
            {name}
          </h1>
          {meta.length ? <span className="font-mono text-ui text-cb-text-soft">{meta.join(" · ")}</span> : null}
        </div>
      </div>
      {bio ? <p className="m-0 max-w-[58ch] text-[1.0625rem]/[1.55]">{bio}</p> : null}
      {actions ? <div className="flex flex-wrap gap-2.5">{actions}</div> : null}
      <div className="flex flex-wrap gap-2">
        {positionsCount > 0 ? <Tag data-testid="legend-positions-count">{plural(positionsCount, "position")}</Tag> : null}
        {lessonsCount > 0 ? <Tag>{plural(lessonsCount, "lesson")}</Tag> : null}
        {themes.length ? <Tag className="whitespace-normal">Themes: {themes.join(" · ")}</Tag> : null}
      </div>
    </section>
  );
}
