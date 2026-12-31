// The Train hub's "Legend lessons" row (phase-08 plan §4 S13 L1; DR/V3TrainHub "Legend lessons · Morphy 2 of 5 · Tal 0
// of 4"), in All training. `TrainToday.lessons` is absent while `learn-v3` is off and empty when no legend has a
// path lesson or the member's progress: the row is hidden then (no dead link). It opens the first legend's next lesson
// (`?from=train`), or the legends catalogue when every listed lesson is done.
import Link from "next/link";
import { ArrowRight, BookOpen } from "lucide-react";
import type { TrainToday } from "@repo/contracts/http/train";
import { legendLessonsModel } from "./learn-rows";

export function LegendLessonsRow({ lessons, className }: { lessons: TrainToday["lessons"]; className: string }) {
  if (!lessons?.length) return null;
  const m = legendLessonsModel(lessons);
  return (
    <Link href={m.href} prefetch={false} className={className} data-testid="train-all-lessons">
      <BookOpen aria-hidden="true" className="size-5 shrink-0" strokeWidth={1.75} />
      <span className="flex min-w-0 flex-auto flex-col">
        <span className="font-medium">Legend lessons</span>
        <span className="text-ui text-cb-text-soft">{m.sub}</span>
      </span>
      <ArrowRight aria-hidden="true" className="size-4 shrink-0" />
    </Link>
  );
}
