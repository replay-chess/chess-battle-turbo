// P14 · The old Vercel project and the new project's crons (plan §8.1 P14). The old project lives in the old account,
// which no tooling here may touch: owner ticks only (each one names the runbook step it prepares).
import { tickParts } from "./context";
import { defineCheck, result } from "./types";

const TICKS = [
  { id: "P14.old-git-disconnected", what: "old Vercel project: Git integration disconnected" },
  { id: "P14.old-firewall-prepared", what: "old Vercel project: firewall rules prepared (disabled)" },
  { id: "P14.old-crons-listed", what: "old Vercel project: its cron jobs listed (to disable at window step 1)" },
  { id: "P14.rollback-token", what: "the second _vercel token for the rollback move exists" },
  { id: "P14.new-crons-disabled", what: "replay-chess: cron jobs disabled until window step 19 (from T-1 d)" },
] as const;

export default defineCheck({
  id: "P14",
  title: "Old Vercel project disconnected and prepared; new project's crons disabled until step 19",
  kind: "owner",
  ticks: TICKS,
  async run(ctx) {
    return result(tickParts(ctx, TICKS));
  },
});
