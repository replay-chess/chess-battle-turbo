"use client";

// "Or pick up where you left off" (404) / "Your saved work is safe" (500) (phase-11 plan §4 S16, S17; boards
// V3iPadPError404, V3iPadPError500): the member's last review and the Mistake Bank's due positions, iPad portrait only.
// It reads ONLY data already on the device, never a new request: the IndexedDB snapshots the product's screens write
// while online (`rc-offline`: `u:<ref>:review:last`, `u:<ref>:bank:due`, lib/offline/idb.ts), and, inside the app
// shell, the cached Train payload (`qk.train.today`, passed in as `cachedDue`). Hidden when there is nothing to show.
//
// Board deviation (recorded in the WP-D hand-back): the boards' "Today's legend" card needs a daily legend in a client
// cache, which no screen in this build stores (P8), so it never shows; the review snapshot carries no position, so the
// "Last review" card shows an icon tile where the board draws a thumbnail.
import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { StaticBoard } from "@/components/board/StaticBoard";
import { BANK_THUMBS_MAX, dayLabel, readOfflineSummary, type BankThumb, type OfflineSummary } from "@/lib/offline/idb";
import { cn } from "@/lib/utils";

export type PickUpData = {
  review: { href: string; title: string; day: string } | null;
  bank: { due: number; thumbs: BankThumb[] } | null;
};

export const PICK_UP_HEADINGS = { "404": "Or pick up where you left off", "500": "Your saved work is safe" } as const;

/** What the block shows from the device's snapshots (+ the cached Train payload's due previews). */
export function pickUpFrom(summary: OfflineSummary | null, cachedDue: { due: number; thumbs: BankThumb[] } | null, now: number): PickUpData {
  const review = summary?.review
    ? { href: `/review/${encodeURIComponent(summary.review.gameRef)}`, title: summary.review.title, day: dayLabel(summary.review.playedAt, now) }
    : null;
  const snap = summary?.bank && summary.bank.due > 0 ? { due: summary.bank.due, thumbs: summary.bank.thumbs } : null;
  const bank = cachedDue && cachedDue.due > 0 ? cachedDue : snap;
  return { review, bank: bank ? { due: bank.due, thumbs: bank.thumbs.slice(0, BANK_THUMBS_MAX) } : null };
}

/** Presentational (the dev route passes fixed data). */
export function PickUpView({ data, heading, className }: { data: PickUpData; heading: keyof typeof PICK_UP_HEADINGS; className?: string }) {
  if (!data.review && !data.bank) return null;
  const id = `pick-up-${heading}`;
  return (
    <section
      aria-labelledby={id}
      data-testid="pick-up"
      className={cn("hidden w-full flex-col gap-2.5 text-left tablet-portrait:flex", className)}
    >
      <h2 id={id} className="text-overline m-0">
        {PICK_UP_HEADINGS[heading]}
      </h2>
      {data.review ? (
        <a href={data.review.href} className="flex min-w-0 items-center gap-3.5 border border-cb-border bg-cb-surface p-3.5 text-cb-text no-underline hover:bg-cb-fill focus-visible:-outline-offset-2">
          <span aria-hidden="true" className="inline-flex size-14 flex-none items-center justify-center bg-cb-fill">
            <RefreshCw size={20} />
          </span>
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="font-medium">Last review</span>
            <span className="truncate text-[0.8125rem] text-cb-text-soft">{[data.review.title, data.review.day].filter(Boolean).join(" · ")}</span>
          </span>
        </a>
      ) : null}
      {data.bank ? (
        <a href="/train/bank" className="flex flex-col gap-2.5 border border-cb-border bg-cb-surface p-3.5 text-cb-text no-underline hover:bg-cb-fill focus-visible:-outline-offset-2">
          <span className="flex items-baseline justify-between gap-2">
            <span className="font-medium">Mistake Bank · due today</span>
            <span className="text-[0.8125rem] text-cb-text-soft">
              {data.bank.due} {data.bank.due === 1 ? "position" : "positions"}
            </span>
          </span>
          {data.bank.thumbs.length ? (
            <span className="grid grid-cols-4 gap-2.5">
              {data.bank.thumbs.map((t, i) => (
                <StaticBoard key={`${t.fen}-${i}`} fen={t.fen} orientation={t.orient} label={t.label} variant="article" className="w-full" />
              ))}
            </span>
          ) : null}
        </a>
      ) : null}
    </section>
  );
}

/** The live block: reads the device's snapshots once on mount. */
export function PickUpWhereYouLeftOff({
  heading,
  cachedDue = null,
}: {
  heading: keyof typeof PICK_UP_HEADINGS;
  cachedDue?: { due: number; thumbs: BankThumb[] } | null;
}) {
  const [summary, setSummary] = useState<OfflineSummary | null>(null);
  const [now] = useState(() => Date.now());
  useEffect(() => {
    let live = true;
    void readOfflineSummary().then((s) => {
      if (live) setSummary(s);
    });
    return () => {
      live = false;
    };
  }, []);
  return <PickUpView data={pickUpFrom(summary, cachedDue, now)} heading={heading} />;
}
