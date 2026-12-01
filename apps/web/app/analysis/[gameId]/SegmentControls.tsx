"use client";

import { cn } from "@/lib/utils";

interface SegmentControlsProps {
  currentSegmentIndex: number;
  totalSegments: number;
  onNextSegment: () => void;
  onPrevSegment: () => void;
  extraControls?: React.ReactNode;
}

export default function SegmentControls({
  currentSegmentIndex,
  totalSegments,
  onNextSegment,
  onPrevSegment,
  extraControls,
}: SegmentControlsProps) {
  return (
    <div className="space-y-2">
      {/* Desktop-only: bigger share button */}
      {extraControls && (
        <div className="hidden lg:flex justify-center px-4">
          {extraControls}
        </div>
      )}

      {/* Mobile/tablet: nav + share row */}
      <div className="flex flex-wrap md:flex-nowrap items-center justify-center gap-2 px-4 lg:hidden">
        {/* Navigation buttons */}
        <div className="flex items-center gap-2">
          <button
            onClick={onPrevSegment}
            disabled={currentSegmentIndex === 0}
            className={cn(
              "w-8 h-8 flex items-center justify-center border transition-colors",
              currentSegmentIndex === 0
                ? "opacity-30 cursor-not-allowed border-cb-border"
                : "border-cb-border-strong bg-cb-hover hover:bg-cb-surface-elevated"
            )}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-cb-text-secondary">
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </button>

          <button
            onClick={onNextSegment}
            disabled={currentSegmentIndex >= totalSegments - 1}
            className={cn(
              "w-8 h-8 flex items-center justify-center border transition-colors",
              currentSegmentIndex >= totalSegments - 1
                ? "opacity-30 cursor-not-allowed border-cb-border"
                : "border-cb-border-strong bg-cb-hover hover:bg-cb-surface-elevated"
            )}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-cb-text-secondary">
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>
        </div>

        {/* Share button — mobile/tablet only (desktop has it above) */}
        {extraControls}
      </div>
    </div>
  );
}
