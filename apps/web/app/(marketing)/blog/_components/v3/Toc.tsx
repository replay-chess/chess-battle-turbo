"use client";

// "On this page" (phase-11 plan S7; board V3BlogPost `.toc`): the article's h2 headings with a scrollspy —
// `aria-current="true"` on the heading the reader is in (the last one at the end of the page). Sticky at desktop width
// below the sticky marketing header (4 rem + 1.5 rem; 3 rem on short viewports), hidden at ≤ 1100 px (the boards).
// The headings come from the server (the MDX source's `## ` lines, ids as the MDX h2 renders them).
import { useEffect, useState } from "react";
import { MKT_LABEL } from "@/components/marketing/styles";
import { track } from "@/lib/analytics/track";
import { cn } from "@/lib/utils";

export type TocHeading = { id: string; text: string };

export function Toc({ slug, headings }: { slug: string; headings: readonly TocHeading[] }) {
  const [active, setActive] = useState<string | null>(headings[0]?.id ?? null);

  useEffect(() => {
    const els = headings.map((h) => document.getElementById(h.id)).filter((e): e is HTMLElement => !!e);
    if (!els.length) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      // The last heading whose top has passed a line a quarter down the viewport.
      const line = window.innerHeight * 0.25;
      let current = els[0]!.id;
      for (const el of els) if (el.getBoundingClientRect().top <= line) current = el.id;
      // At the end of the page a short last section can never reach that line: the reader is in it.
      const se = document.scrollingElement ?? document.documentElement;
      if (window.scrollY > 0 && window.innerHeight + window.scrollY >= se.scrollHeight - 2) current = els[els.length - 1]!.id;
      setActive(current);
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    update();
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [headings]);

  if (!headings.length) return null;
  return (
    <nav aria-label="On this page" className="sticky top-[5.5rem] flex flex-col gap-1 self-start max-[68.75rem]:hidden [@media(max-height:640px)]:top-[4.5rem]" data-testid="blog-toc">
      <span className={cn(MKT_LABEL, "mb-2")}>On this page</span>
      {headings.map((h) => (
        <a
          key={h.id}
          href={`#${h.id}`}
          aria-current={active === h.id ? "true" : undefined}
          onClick={() => track("blog_toc_clicked", { slug, heading_id: h.id })}
          className="flex min-h-8 items-center border-l border-cb-border pl-3 text-ui text-cb-text-soft no-underline hover:text-cb-text aria-[current=true]:border-l-cb-accent aria-[current=true]:text-cb-text"
        >
          {h.text}
        </a>
      ))}
    </nav>
  );
}
