// The legend-lesson card slot (phase-05 plan §2.2, coverage C-05/C-06): `SessionSummary.next.lesson` and
// `BankPage.lesson` are `LessonCard | null` with a frozen contract. Null (P5, `learn-v3` off, no lesson left) renders
// nothing; Phase 8 fills the field (`lib/train/slots/lesson-card.server.ts`) and adds only presentation here.
//
//   variant "inline"   (summary, C-05) "Legend lesson: forks in Morphy's Opera Game" (DR/V3SessionSummary)
//   variant "caughtup" (bank, C-06)    a link row: "Legend lesson on your top theme" over "Morphy's Opera Game · 4 min"
//                                      when the card's title starts with the bank's top theme (`topTheme`, its plural
//                                      label), else "Legend lesson" over the title (DR/V3BankCaughtUp, plan S13 L4)
import Link from "next/link";
import { ArrowRight, BookOpen } from "lucide-react";
import type { LessonCard } from "@repo/contracts/http/train";

export type LessonCardVariant = "inline" | "caughtup";

/** The caught-up row's two lines (pure; exported for the unit test). */
export function caughtUpLines(lesson: Pick<LessonCard, "title" | "minutes">, topTheme: string | undefined): { heading: string; sub: string } {
  const prefix = topTheme ? `${topTheme.toLowerCase()} in ` : null;
  const matched = prefix !== null && lesson.title.toLowerCase().startsWith(prefix);
  const game = matched ? lesson.title.slice(prefix.length) : lesson.title;
  return { heading: matched ? "Legend lesson on your top theme" : "Legend lesson", sub: `${game} · ${lesson.minutes} min` };
}

export function LessonCardSlot({
  lesson,
  className,
  onClick,
  variant = "inline",
  topTheme,
}: {
  lesson: LessonCard | null;
  className?: string;
  onClick?: () => void;
  variant?: LessonCardVariant;
  /** `variant="caughtup"`: the bank's focus theme label ("Forks"). */
  topTheme?: string;
}) {
  if (!lesson) return null;
  if (variant === "caughtup") {
    const lines = caughtUpLines(lesson, topTheme);
    return (
      <Link href={lesson.href} prefetch={false} className={className} onClick={onClick} data-testid="lesson-card" data-variant="caughtup">
        <BookOpen aria-hidden="true" className="size-[18px] shrink-0" strokeWidth={2} />
        <span className="flex min-w-0 flex-auto flex-col">
          <span>{lines.heading}</span>
          <span className="text-[0.8125rem] text-cb-text-soft">{lines.sub}</span>
        </span>
        <ArrowRight aria-hidden="true" className="size-4 shrink-0" />
      </Link>
    );
  }
  return (
    <Link href={lesson.href} prefetch={false} className={className} onClick={onClick} data-testid="lesson-card">
      Legend lesson: {lesson.title}
      <span className="sr-only"> · {lesson.minutes} min</span>
    </Link>
  );
}
