// P5's two lesson-card slots (phase-08 plan §4 S13 L3/L4; coverage C-05, C-06; flow edge E60), filled from WP-7's
// resolver `lessonCardMatchFor` (§8.7: the published lessons tagged with the theme, the first not completed, else the
// first; with no tagged lesson, the plan's lesson titled without the theme, `themeMatched: false`).
//
//   summaryLessonCard(viewer, summary)    SessionSummary.next.lesson   theme = the session's top theme   ?from=summary
//   bankCaughtUpLessonCard(viewer, bank)  BankPage.lesson (caughtup)   theme = the bank's focus theme    ?from=bank
//
// Both return null while `learn-v3` is off or nothing is left to suggest, so the slot renders nothing (no dead link).
// The summary's card reads "Legend lesson: forks in Morphy's Opera Game" when matched, "Legend lesson: Morphy's Opera
// Game" otherwise (LessonCardSlot's prefix). The caught-up card's title is the same string; `LessonCardSlot`
// `variant="caughtup"` turns a title that starts with the bank's top theme into "Legend lesson on your top theme" over
// "Morphy's Opera Game · 4 min", and any other into "Legend lesson" over the title (L4's fallback wording).
// Cost: ≤ 1 statement (the viewer's completed lessons, shared within the request), none with the flag off.
// No `import "server-only"` here and only lazy imports of the server-only resolvers (after the flag check): P5's
// plain-node unit tests load bank.server.ts / today.server.ts, which import this module; it is imported only by
// server modules.
import type { BankPage, LessonCard as TrainLessonCard, SessionSummary } from "@repo/contracts/http/train";
import { requestNow } from "@/lib/api/now";
import type { Viewer } from "@/lib/auth/viewer";
import { learnSlotsOn, noteSlotShown, p5Card, type LessonSlot } from "./slot-common.server";

type SlotViewer = Pick<Viewer, "id" | "ref" | "user" | "entitlement">;

/**
 * The theme a slot asks for, or "" for none: `lessonCardMatchFor` then finds no tagged lesson and falls back to the
 * plan's lesson (the first path lesson not completed), titled without a theme.
 */
function themeOrNone(theme: string | null | undefined): string {
  return theme ?? "";
}

async function cardFor(viewer: SlotViewer, theme: string, from: "summary" | "bank", slot: LessonSlot): Promise<TrainLessonCard | null> {
  if (!(await learnSlotsOn(viewer))) return null;
  const { lessonCardMatchFor } = await import("@/lib/learn/slots.server");
  const hit = await lessonCardMatchFor(viewer, { theme, from });
  if (!hit) return null;
  noteSlotShown(viewer, { slot, slug: hit.card.slug, themeMatched: hit.themeMatched }, await requestNow());
  return p5Card(hit.card);
}

/** L3 (C-05): `SessionSummary.next.lesson` for a finished session; null with `learn-v3` off or no lesson left. */
export async function summaryLessonCard(viewer: SlotViewer, summary: Pick<SessionSummary, "themes">): Promise<TrainLessonCard | null> {
  return cardFor(viewer, themeOrNone(summary.themes[0]?.key), "summary", "summary");
}

/** L4 (C-06): `BankPage.lesson`, only in the caught-up state; null otherwise, with `learn-v3` off or no lesson left. */
export async function bankCaughtUpLessonCard(viewer: SlotViewer, bank: Pick<BankPage, "state" | "focusTheme">): Promise<TrainLessonCard | null> {
  if (bank.state !== "caughtup") return null;
  return cardFor(viewer, themeOrNone(bank.focusTheme.key), "bank", "bank_caughtup");
}
