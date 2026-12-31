"use client";

// The lesson transport (S7 `LessonTransport`): Previous move, Play/Pause, the progress bar, Next move and the
// narration speed (1× → 1.5× → 2×). In the panel's foot on desktop and iPad landscape; BoardStage's control bar on
// phones and iPad portrait, where it replaces the tab bar. Keys: Space, ←/→, 1/2/3 (LessonPlayer).
import { ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";

export type TransportProps = {
  playing: boolean;
  canPlay: boolean;
  canPrev: boolean;
  canNext: boolean;
  /** 0–1. */
  progress: number;
  speed: 1 | 1.5 | 2;
  playLabel: string;
  onPrev: () => void;
  onToggle: () => void;
  onNext: () => void;
  onSpeed: () => void;
  testId?: string;
};

export function LessonTransport(p: TransportProps) {
  return (
    <div className="ls-transport-row" data-testid={p.testId ?? "lesson-transport"}>
      <button type="button" className="ls-ib" onClick={p.onPrev} disabled={!p.canPrev} aria-label="Previous move" aria-keyshortcuts="ArrowLeft">
        <ChevronLeft aria-hidden="true" size={20} />
      </button>
      <button
        type="button"
        className="ls-ib"
        onClick={p.onToggle}
        disabled={!p.canPlay && !p.playing}
        aria-pressed={p.playing}
        aria-label={p.playLabel}
        aria-keyshortcuts="Space"
      >
        {p.playing ? <Pause aria-hidden="true" size={20} /> : <Play aria-hidden="true" size={20} />}
      </button>
      <div className="ls-bar" aria-hidden="true">
        <span style={{ width: `${Math.round(p.progress * 100)}%` }} />
      </div>
      <button type="button" className="ls-ib" onClick={p.onNext} disabled={!p.canNext} aria-label="Next move" aria-keyshortcuts="ArrowRight">
        <ChevronRight aria-hidden="true" size={20} />
      </button>
      <button type="button" className="ls-chip ls-speed" onClick={p.onSpeed} aria-label={`Narration speed ${p.speed}×`} aria-keyshortcuts="1 2 3">
        {p.speed}×
      </button>
    </div>
  );
}
