"use client";

// The lesson's story (S7 "story (toggle)"): the game's background, shown in the panel on desktop and iPad landscape,
// and in a bottom Sheet on phones and iPad portrait. Esc closes it (LessonPlayer's keys; the Sheet's own Esc too).
import { BookOpen } from "lucide-react";
import { Sheet, SheetContent } from "@/components/ui/sheet";

export function StoryText({ story }: { story: string }) {
  return (
    <p className="ls-story ls-fade" data-testid="lesson-story">
      {story}
    </p>
  );
}

/** The Story toggle of the panel header (`aria-pressed`). */
export function StoryToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button type="button" className="ls-chip" aria-pressed={open} onClick={onToggle} data-testid="lesson-story-toggle">
      <BookOpen aria-hidden="true" size={16} />
      Story
    </button>
  );
}

/** Phones and iPad portrait: the story in a bottom sheet. */
export function StorySheet({ open, title, story, onOpenChange }: { open: boolean; title: string; story: string; onOpenChange: (open: boolean) => void }) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent title={`${title}: the story`} data-testid="lesson-story-sheet">
        <StoryText story={story} />
      </SheetContent>
    </Sheet>
  );
}
