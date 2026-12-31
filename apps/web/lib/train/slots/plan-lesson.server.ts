// P5 plan step 3 (phase-08 plan §4 S13 L2): "Legend lesson: Morphy's Opera Game · Development beats material · ~4 min",
// from WP-7's `nextLessonForPlan(viewer, {focusTheme})` (§8.7: the first published path lesson not completed, else a
// not-completed lesson on the focus theme, else null). The plan builder (`TRN plan.ts buildDailyPlan`, input `lesson`)
// appends the step; it is omitted when this returns null (flag off, or every lesson completed), which keeps "0 of 2".
// The plan is frozen once per local day, so this runs once per member and day. The step is Done when LRN-2 completes
// that lesson on the plan's day (`lessonStepBit`, matched on the step's href slug).
// No `import "server-only"` here and only lazy imports of the server-only resolvers (after the flag check): P5's
// plain-node unit tests load bank.server.ts / today.server.ts, which import this module; it is imported only by
// server modules.
import type { PlanLesson } from "@repo/chess-training/plan";
import { requestNow } from "@/lib/api/now";
import type { Viewer } from "@/lib/auth/viewer";
import { learnSlotsOn, noteSlotShown } from "./slot-common.server";

type SlotViewer = Pick<Viewer, "id" | "ref" | "user" | "entitlement">;

/** The plan's lesson step input, or null (flag off, no published lesson left). ≤ 1 statement. `now` = the plan's clock (the
 * sample's UTC day must be the request's, as the hub row's is); default: the request's time. */
export async function planLessonStep(viewer: SlotViewer, o: { focusTheme: string | null; now?: Date }): Promise<PlanLesson | null> {
  if (!(await learnSlotsOn(viewer))) return null;
  const [{ lessonCardTitle, nextLessonForPlan }, { lessonsIndex }] = await Promise.all([import("@/lib/learn/slots.server"), import("@/lib/data/catalog/volumes")]);
  const card = await nextLessonForPlan(viewer, { focusTheme: o.focusTheme });
  if (!card) return null;
  const row = [...(await lessonsIndex()).values()].find((l) => l.slug === card.slug);
  if (!row) return null;
  noteSlotShown(viewer, { slot: "plan_step", slug: card.slug, themeMatched: o.focusTheme !== null && row.themes.includes(o.focusTheme) }, o.now ?? (await requestNow()));
  return { slug: card.slug, title: lessonCardTitle(row, null), idea: row.idea, minutes: card.minutes, href: card.href };
}
