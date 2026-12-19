// The launch's fixed copy (phase-13 plan §4 S1 L1, S2 L2/L3, §10.1 annotations; verify-1 plan-completeness F10, UI F2).
// The runbook (docs/runbooks/launch.md) quotes these strings and `launch-copy.test.ts` keeps them equal, so the owner
// approves one text in one place. Brand spelling "ReplayChess" (the design system's only form; the launch e-mails use it).
//
// L1 carries no duration: P11's maintenance page already shows the countdown and appends "Back around HH:MM UTC (your
// time)", and the notice goes active at T+38 for about 20-30 minutes, so "Back in about an hour" contradicted both.

/** The maintenance notice (P11 `notice:set --message`), ≤ 160 characters. */
export const L1_NOTICE = "ReplayChess is moving to its new coaching app. Your account, games and membership come with you.";

/** The status page announcement (Better Stack), with the window's date (YYYY-MM-DD). */
export function l2Announcement(date: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("the window date must be YYYY-MM-DD");
  return `Planned move to the new ReplayChess, ${date} 04:00–05:00 UTC. Sign-in, games and memberships carry over. Follow progress here.`;
}

/** The status page's resolved update. */
export const L3_RESOLVED = "Done. Welcome to the new ReplayChess.";

/** PostHog annotations the launch writes (scripts/launch/annotate.ts; "Launch opened" is open.ts's own). */
export const ANNOTATIONS = ["Launch freeze", "Rollback R1", "Rollback R2", "Rollback R3", "Rollback R4"] as const;
export type LaunchAnnotation = (typeof ANNOTATIONS)[number];
