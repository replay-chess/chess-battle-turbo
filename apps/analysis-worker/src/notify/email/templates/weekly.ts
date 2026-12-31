// WEEKLY_PROGRESS (phase-10 plan §8.11 "Weekly"): the ISO week's games, average accuracy and its change against the
// week before, mistakes fixed and the training streak. Bulk (List-Unsubscribe).
import { layout, type RenderedEmail } from "./layout";
import { int, type TemplateInput } from "./types";

export function weeklyEmail(i: TemplateInput): RenderedEmail {
  const games = int(i.data.games);
  const accuracy = typeof i.data.accuracy === "number" ? Math.round(i.data.accuracy * 10) / 10 : null;
  const change = typeof i.data.accuracyChange === "number" ? Math.round(i.data.accuracyChange * 10) / 10 : null;
  const fixed = int(i.data.fixed);
  const streak = int(i.data.streak);
  const lines: string[] = [];
  lines.push(`You played ${games} ${games === 1 ? "game" : "games"} this week.`);
  if (accuracy !== null) {
    const delta = change === null || change === 0 ? "" : change > 0 ? ` (up ${change} from last week)` : ` (down ${Math.abs(change)} from last week)`;
    lines.push(`Average accuracy: ${accuracy}%${delta}.`);
  }
  lines.push(`Mistakes fixed: ${fixed}.`);
  if (streak > 0) lines.push(`Training streak: ${streak} ${streak === 1 ? "day" : "days"}.`);
  const subject = accuracy !== null ? `Your week: ${games} ${games === 1 ? "game" : "games"}, ${accuracy}% accuracy` : `Your week: ${games} ${games === 1 ? "game" : "games"}`;
  return {
    subject,
    ...layout({
      base: i.base,
      firstName: i.firstName,
      preview: lines[0]!,
      heading: "Your week in chess",
      paragraphs: lines,
      action: { label: "See your games", path: i.url ?? "/games" },
      unsubscribeUrl: i.unsubscribeUrl,
    }),
  };
}
