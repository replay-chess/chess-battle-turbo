"use client";

import { useEffect, useRef, useState } from "react";
import type { ExplanationData } from "@/lib/hooks/useExplanationPlayer";

interface NarrationDisplayProps {
  explanation: ExplanationData;
  currentSegmentIndex: number;
  hideShowMore?: boolean;
}

// Single line height (text-sm leading-relaxed ≈ 24px)
const LINE_HEIGHT = 24;

export default function NarrationDisplay({
  explanation,
  currentSegmentIndex,
  hideShowMore,
}: NarrationDisplayProps) {
  const textRef = useRef<HTMLParagraphElement>(null);
  const [isExpanded, setIsExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const [isDesktop, setIsDesktop] = useState(false);
  const measureRef = useRef<HTMLDivElement>(null);
  const expanded = isExpanded || isDesktop;

  // On desktop (md+), always show expanded
  useEffect(() => {
    const mql = window.matchMedia("(min-width: 768px)");
    setIsDesktop(mql.matches);
    const handler = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    mql.addEventListener("change", handler);
    return () => mql.removeEventListener("change", handler);
  }, []);

  // Reset on segment change
  useEffect(() => {
    setIsExpanded(false);
    if (textRef.current) textRef.current.scrollTop = 0;
  }, [currentSegmentIndex]);

  // Measure overflow
  useEffect(() => {
    if (measureRef.current) {
      setOverflows(measureRef.current.scrollHeight > LINE_HEIGHT);
    }
  }, [currentSegmentIndex]);

  const segment = explanation.segments[currentSegmentIndex];
  if (!segment) return null;

  const containerStyle = expanded
    ? { fontFamily: "'Geist', sans-serif" }
    : { fontFamily: "'Geist', sans-serif", maxHeight: `${LINE_HEIGHT}px`, overflow: "hidden" as const };

  return (
    <div className="px-4 py-3 relative">
      <div ref={measureRef} className="absolute inset-x-0 px-4 invisible" aria-hidden>
        <p style={{ fontFamily: "'Geist', sans-serif" }} className="text-sm leading-relaxed">
          {segment.narration}
        </p>
      </div>
      <p
        ref={textRef}
        style={containerStyle}
        className="text-cb-text/80 text-sm leading-relaxed"
      >
        {segment.narration}
      </p>
      {!hideShowMore && overflows && !isDesktop && (
        <button
          onClick={() => setIsExpanded((v) => !v)}
          className="mt-1.5 text-[10px] text-cb-text-muted hover:text-cb-text-secondary transition-colors tracking-wider uppercase"
          style={{ fontFamily: "'Geist', sans-serif" }}
        >
          {isExpanded ? "Show less" : "Show more"}
        </button>
      )}
    </div>
  );
}
