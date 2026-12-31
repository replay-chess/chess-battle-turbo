"use client";

// The lesson-complete card (phase-08 plan S8; board V3LessonComplete): eyebrow "Legend lesson · Morphy · 2 of 5",
// the stars (`StarRating`, role=img "2 of 3 stars"), "Lesson complete", the sentence, "Best: 3 stars" when an earlier
// run did better, the derived first-lesson milestone, and the CTAs: the next lesson (D8-11) or "You finished every
// Morphy lesson", "Replay for 3 Stars" (hidden at 3 stars), "Play It Out from Move 10 vs the Engine" (only when the
// lesson has a practice position), "Back to Legend Lessons". The final board is the page's (a server StaticBoard).
import Link from "next/link";
import { ChevronRight, RotateCcw, Swords, Undo2 } from "lucide-react";
import { useEffect, useRef } from "react";
import { StarRating } from "@/components/learn/StarRating";
import { Tag } from "@/components/ui/tag";
import { trackLesson } from "./lesson-telemetry";
import "./lesson.css";

export type LessonCompleteCardProps = {
  slug: string;
  legendShort: string;
  /** "2 of 5" (the lesson's place among the legend's published lessons). */
  indexLabel: string;
  stars: number;
  bestStars: number;
  sentence: string;
  milestone: boolean;
  next: { title: string; href: string; order: "legend" | "path" } | null;
  replayHref: string;
  playItOut: { href: string; fromMove: number } | null;
  backHref: string;
  /** The static final board and its caption (server-rendered). */
  board: React.ReactNode;
};

export function LessonCompleteCard(p: LessonCompleteCardProps) {
  const viewed = useRef(false);
  useEffect(() => {
    if (viewed.current) return;
    viewed.current = true;
    trackLesson("learn_lesson_complete_viewed", { slug: p.slug, stars: p.stars, has_next: p.next !== null, milestone: p.milestone });
  }, [p.slug, p.stars, p.next, p.milestone]);

  return (
    <div className="ls-done" data-rc-lock="" data-testid="lesson-complete">
      <div className="ls-done__grid">
        <div className="ls-done__card">
          <span className="ls-lbl">{`Legend lesson · ${p.legendShort} · ${p.indexLabel}`}</span>
          <StarRating stars={p.stars} animate data-testid="lesson-complete-stars" />
          <h1 className="ls-done__h1">Lesson complete</h1>
          <p className="ls-done__sentence" data-testid="lesson-complete-sentence">
            {p.sentence}
          </p>
          {p.bestStars > p.stars ? (
            <span className="ls-lbl" data-testid="lesson-complete-best">{`Best: ${p.bestStars} ${p.bestStars === 1 ? "star" : "stars"}`}</span>
          ) : null}
          {p.milestone ? (
            <Tag tone="good" className="self-start" data-testid="lesson-complete-milestone">
              Milestone · first legend lesson finished
            </Tag>
          ) : null}
          <nav className="ls-done__ctas" aria-label="What next">
            {p.next ? (
              <Link
                className="ls-btn-p"
                href={p.next.href}
                onClick={() => trackLesson("learn_lesson_next_clicked", { slug: p.slug, target_order: p.next!.order })}
                data-testid="lesson-complete-next"
              >
                {`Next Lesson: ${p.next.title}`}
              </Link>
            ) : (
              <p className="ls-done__sentence" data-testid="lesson-complete-last" style={{ margin: "0 0 10px" }}>
                {`You finished every ${p.legendShort} lesson.`}
              </p>
            )}
            {p.stars < 3 ? (
              <Link className="ls-row" href={p.replayHref} onClick={() => trackLesson("learn_lesson_replay_clicked", { slug: p.slug })} data-testid="lesson-complete-replay">
                <RotateCcw aria-hidden="true" size={18} />
                <span style={{ flex: "1 1 auto" }}>Replay for 3 Stars</span>
                <ChevronRight aria-hidden="true" size={16} />
              </Link>
            ) : null}
            {p.playItOut ? (
              <Link
                className="ls-row"
                href={p.playItOut.href}
                onClick={() => trackLesson("learn_lesson_play_it_out_clicked", { slug: p.slug })}
                data-testid="lesson-complete-play-it-out"
              >
                <Swords aria-hidden="true" size={18} />
                <span style={{ flex: "1 1 auto" }}>{`Play It Out from Move ${p.playItOut.fromMove} vs the Engine`}</span>
                <ChevronRight aria-hidden="true" size={16} />
              </Link>
            ) : null}
            <Link className="ls-row" href={p.backHref} data-testid="lesson-complete-back">
              <Undo2 aria-hidden="true" size={18} />
              <span style={{ flex: "1 1 auto" }}>Back to Legend Lessons</span>
              <ChevronRight aria-hidden="true" size={16} />
            </Link>
          </nav>
        </div>
        <div className="ls-done__board">{p.board}</div>
      </div>
    </div>
  );
}
