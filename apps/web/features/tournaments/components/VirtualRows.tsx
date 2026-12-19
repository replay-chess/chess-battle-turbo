"use client";
// The virtualised list body (phase-12 plan §4.3 "Player list", §4.4 "Standings", CA §2.10): loaded through
// next/dynamic ONLY when a list passes 200 rows (`LongList`), so @tanstack/react-virtual is not in the route's first
// load. The scroll container is the list's one scroll region (`rc-scroll`, keyboard-reachable).
import { useEffect, useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";

export type VirtualRowsProps = {
  count: number;
  rowHeight: number;
  label: string;
  role: "list";
  renderRow: (index: number) => React.ReactNode;
  onEndReached?: () => void;
  className?: string;
};

export default function VirtualRows({ count, rowHeight, label, role, renderRow, onEndReached, className }: VirtualRowsProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({ count, getScrollElement: () => scroller.current, estimateSize: () => rowHeight, overscan: 8 });
  const items = v.getVirtualItems();
  const last = items.length ? items[items.length - 1]!.index : -1;
  useEffect(() => {
    if (last >= count - 10) onEndReached?.();
  }, [last, count, onEndReached]);
  return (
    <div ref={scroller} className={className ? `rc-scroll tn-scroll ${className}` : "rc-scroll tn-scroll"} data-rc-scroll="" role="region" aria-label={label} tabIndex={0} data-virtual="">
      <div role={role} style={{ height: v.getTotalSize(), position: "relative" }}>
        {items.map((it) => (
          <div key={it.key} style={{ position: "absolute", top: 0, left: 0, right: 0, transform: `translateY(${it.start}px)` }}>
            {renderRow(it.index)}
          </div>
        ))}
      </div>
    </div>
  );
}
