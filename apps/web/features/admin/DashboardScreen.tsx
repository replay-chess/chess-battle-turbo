// `/admin` v3 (phase-12 plan §4.10; board V4Admin `default`): six tiles in `repeat(6, minmax(0,1fr))`, then the grid
// `minmax(0,1fr) minmax(320px,380px)` with Recent activity (scrolls inside its panel) and Quick actions + Health. The
// tiles are server-rendered from ADM-1; activity and health are client islands. No "use client": the demo route renders
// it with fixture data (`demo`), which turns every request off.
import type { ActivityRow, AdminHealth, AdminMetrics } from "@repo/contracts/http/admin";
import { ActivityFeed } from "./components/ActivityFeed";
import { AdminPageHeader } from "./components/AdminNav";
import { HealthCard } from "./components/HealthCard";
import { MetricTile, formatCount } from "./components/MetricTile";

const plural = (n: number, one: string, many = `${one}s`) => `${formatCount(n)} ${n === 1 ? one : many}`;

/** The tiles' sub lines (board copy: "+6 this week", "41 today", "2 past due", "12 drafts", "3 need portraits", "1 live · 3 upcoming"). */
export function tileLines(m: AdminMetrics) {
  return [
    { key: "users", label: "Users", value: m.users.total, sub: `+${formatCount(m.users.week)} this week` },
    { key: "games", label: "Games", value: m.games.total, sub: `${formatCount(m.games.today)} today` },
    { key: "members", label: "Active members", value: m.members.active, sub: `${formatCount(m.members.pastDue)} past due` },
    { key: "positions", label: "Positions", value: m.positions.total, sub: plural(m.positions.drafts, "draft") },
    {
      key: "legends",
      label: "Legends",
      value: m.legends.total,
      sub: `${formatCount(m.legends.needPortraits)} ${m.legends.needPortraits === 1 ? "needs a portrait" : "need portraits"}`,
    },
    { key: "tournaments", label: "Tournaments", value: m.tournaments.total, sub: `${formatCount(m.tournaments.live)} live · ${formatCount(m.tournaments.upcoming)} upcoming` },
  ] as const;
}

export function DashboardScreen({
  metrics,
  activity,
  timeZone,
  demo,
}: {
  metrics: AdminMetrics;
  activity: { items: ActivityRow[]; nextCursor: string | null };
  timeZone?: string;
  demo?: { health: AdminHealth };
}) {
  return (
    <>
      <AdminPageHeader title="Dashboard" />
      <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] gap-4 admin-stack:grid-rows-none">
        <div data-testid="admin-tiles" className="grid grid-cols-6 gap-2.5 narrow:grid-cols-3 admin-stack:grid-cols-2">
          {tileLines(metrics).map((t) => (
            <MetricTile key={t.key} testId={`tile-${t.key}`} label={t.label} value={t.value} sub={t.sub} />
          ))}
        </div>
        <div className="grid min-h-0 grid-cols-[minmax(0,1fr)_minmax(320px,380px)] grid-rows-[minmax(0,1fr)] gap-4 narrow:grid-cols-[minmax(0,1fr)_300px] admin-stack:grid-cols-1 admin-stack:grid-rows-none">
          <ActivityFeed initial={activity} timeZone={timeZone} demo={Boolean(demo)} />
          <HealthCard demo={demo?.health} />
        </div>
      </div>
    </>
  );
}
