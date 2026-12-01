/**
 * Portrait (P8 plan D8-18, S5/S6): a legend's licensed portrait, or their initials.
 *
 * - With a portrait (`LegendCard.portrait`: public domain or CC with attribution, pre-sized on R2 at 96 and 256 px):
 *   a plain `<img>` (`unoptimized` by construction: no Vercel image transformation, F-VER-4) with `width`/`height`
 *   set, `loading="lazy"` unless `priority`, the 256 px file for sizes above 96. Decorative (`alt=""`): the name is
 *   always next to it.
 * - Without one (every legend until the owner authors `content/legends/portraits.json`, and every living legend
 *   without consent): the initials in the ink disc of the boards (`.av.dk`).
 * - `caption`: a `<figure>` with the credit in a `figcaption` (S6 hero; `portraitCredit`).
 */
import { cn } from "@/lib/utils";

export type PortraitData = { url96: string; url256: string; credit: string } | null;

export type PortraitProps = {
  name: string;
  initials: string;
  portrait: PortraitData;
  /** Px; the card uses 52, the hero 72. */
  size?: number;
  priority?: boolean;
  /** Show the credit under the image (only when there is a portrait). */
  caption?: boolean;
  className?: string;
};

export function Portrait({ name, initials, portrait, size = 52, priority = false, caption = false, className }: PortraitProps) {
  if (!portrait) {
    return (
      <span
        aria-hidden="true"
        className={cn(
          "inline-flex shrink-0 items-center justify-center rounded-full border border-cb-accent bg-cb-accent font-mono font-medium text-cb-accent-fg",
          size >= 64 ? "text-base" : "text-sm",
          className,
        )}
        style={{ width: size, height: size }}
        data-testid="legend-initials"
      >
        {initials}
      </span>
    );
  }
  const img = (
    // eslint-disable-next-line @next/next/no-img-element -- D8-18: pre-sized R2 files rendered unoptimized (no image transformation cost)
    <img
      src={size > 96 ? portrait.url256 : portrait.url96}
      alt=""
      width={size}
      height={size}
      loading={priority ? "eager" : "lazy"}
      decoding="async"
      className={cn("shrink-0 rounded-full border border-cb-border-strong object-cover", !caption && className)}
      style={{ width: size, height: size }}
      data-testid="legend-portrait"
      data-name={name}
    />
  );
  if (!caption) return img;
  return (
    <figure className={cn("m-0 flex shrink-0 flex-col items-center gap-1", className)}>
      {img}
      <figcaption className="max-w-[160px] text-center text-2xs text-cb-text-soft" data-testid="legend-portrait-credit">
        {portrait.credit}
      </figcaption>
    </figure>
  );
}
