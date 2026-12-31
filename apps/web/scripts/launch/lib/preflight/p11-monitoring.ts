// P11 · Sentry and uptime monitoring (plan §8.1 P11, §10.2, §10.3; P13-I). Live: the alert rules, metric alerts and
// cron monitors by `scripts/ops/sentry-alerts.ts --check --env production`, and the monitors + status page by
// `scripts/ops/uptimerobot.ts --check` — or `betterstack.ts --check` when the owner chose the D11 fallback
// (BETTERSTACK_API_TOKEN set and no UPTIMEROBOT_API_KEY). The three Sentry projects' DSNs are env names (P1).
import { livePart, type PreflightContext } from "./context";
import { opsPart, runOpsTool } from "./ops-tools";
import { defineCheck, result, type Part } from "./types";

export default defineCheck({
  id: "P11",
  title: "Sentry alert rules and cron monitors; UptimeRobot (or Better Stack) monitors and status page",
  kind: "live",
  async run(ctx: PreflightContext) {
    const parts: Part[] = [];
    parts.push(...(await livePart("sentry", async () => opsPart("sentry", await runOpsTool(ctx, "scripts/ops/sentry-alerts.ts", ["--check", "--env", "production"], "sentry.io")))));
    const fallback = !ctx.env.UPTIMEROBOT_API_KEY && Boolean(ctx.env.BETTERSTACK_API_TOKEN);
    const uptime = fallback
      ? { name: "uptime (Better Stack)", file: "scripts/ops/betterstack.ts", host: "uptime.betterstack.com" }
      : { name: "uptime (UptimeRobot)", file: "scripts/ops/uptimerobot.ts", host: "api.uptimerobot.com" };
    parts.push(...(await livePart(uptime.name, async () => opsPart(uptime.name, await runOpsTool(ctx, uptime.file, ["--check", "--env", "production"], uptime.host)))));
    return result(parts);
  },
});
