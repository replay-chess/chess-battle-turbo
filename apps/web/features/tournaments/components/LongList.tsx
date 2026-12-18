"use client";
// A list body that stays a plain ScrollRegion up to 200 rows and switches to the virtualised body above that (phase-12
// plan §4.3, §4.4, CA §2.10). The virtualiser is a next/dynamic import, so it loads only for a field that big.
import { useEffect, useRef } from "react";
import dynamic from "next/dynamic";
import { ScrollRegion } from "@/components/layout/ScrollRegion";

/** Above this many rows the list virtualises (§4.3). */
export const VIRTUALIZE_ABOVE = 200;

const VirtualRows = dynamic(() => import("./VirtualRows"), { ssr: false });

export type LongListProps = {
  count: number;
  rowHeight: number;
  /** The scroll region's accessible name. */
  label: string;
  renderRow: (index: number) => React.ReactNode;
  /** Load the next page when the end comes near. */
  onEndReached?: () => void;
  className?: string;
  "data-testid"?: string;
};

export function LongList({ count, rowHeight, label, renderRow, onEndReached, className, "data-testid": testId }: LongListProps) {
  if (count > VIRTUALIZE_ABOVE) {
    return (
      <div className="tn-scroll" style={{ display: "grid", minHeight: 0 }} data-testid={testId}>
        <VirtualRows count={count} rowHeight={rowHeight} label={label} role="list" renderRow={renderRow} onEndReached={onEndReached} className={className} />
      </div>
    );
  }
  return (
    <ScrollRegion label={label} className={className ? `tn-scroll ${className}` : "tn-scroll"} data-testid={testId}>
      <div role="list">{Array.from({ length: count }, (_, i) => renderRow(i))}</div>
      {onEndReached ? <EndSentinel onVisible={onEndReached} /> : null}
    </ScrollRegion>
  );
}

/** Calls `onVisible` when the end of the list scrolls into view (the next TOU-3 / TOU-6 page). */
function EndSentinel({ onVisible }: { onVisible: () => void }) {
  const el = useRef<HTMLDivElement>(null);
  const latest = useRef(onVisible);
  useEffect(() => {
    latest.current = onVisible;
  });
  useEffect(() => {
    const node = el.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) latest.current();
    }, { rootMargin: "200px 0px" });
    io.observe(node);
    return () => io.disconnect();
  }, []);
  return <div ref={el} aria-hidden="true" style={{ height: 1 }} />;
}
