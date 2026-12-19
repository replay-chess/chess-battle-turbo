/**
 * The "Launch hypercare" PostHog dashboard (phase-13 plan §10.1; build plan P13-I) as PostHog insight payloads.
 * Offline only: it reads `ops/posthog/launch-hypercare.json` and prints, for each insight, the body PostHog's
 * `POST /api/projects/:project_id/insights/` takes (`query` = InsightVizNode with a TrendsQuery or FunnelsQuery), so
 * the owner can create them through the PostHog UI or MCP (docs/runbooks/monitoring.md). It never calls PostHog.
 *
 *   pnpm tsx scripts/ops/posthog-dashboard.ts            print the payloads as JSON
 *   pnpm tsx scripts/ops/posthog-dashboard.ts --summary  one line per insight
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DASHBOARD_FILE = path.resolve(HERE, "../../ops/posthog/launch-hypercare.json");

export interface PropertyFilter {
  key: string;
  type: "event" | "person";
  operator: "exact" | "is_not";
  value: string[];
}

export interface SeriesDef {
  event: string;
  math?: "total" | "dau" | "sum" | "p95";
  mathProperty?: string;
  properties?: PropertyFilter[];
}

export interface InsightDef {
  id: string;
  name: string;
  description: string;
  kind: "trends" | "funnel";
  interval?: "hour" | "day" | "week";
  series?: SeriesDef[];
  steps?: SeriesDef[];
  breakdown?: { property: string; type: "event" | "person" };
  conversionWindow?: { value: number; unit: "hour" | "day" };
}

export interface DashboardDef {
  version: number;
  dashboard: { name: string; description: string; tags: string[]; pinned: boolean; dateRange: { date_from: string } };
  commonFilters: { filterTestAccounts: boolean; properties: PropertyFilter[] };
  insights: InsightDef[];
  annotations: string[];
}

export function loadDashboard(file = DASHBOARD_FILE): DashboardDef {
  return JSON.parse(readFileSync(file, "utf8")) as DashboardDef;
}

function eventsNode(s: SeriesDef): Record<string, unknown> {
  return {
    kind: "EventsNode",
    event: s.event,
    name: s.event,
    math: s.math ?? "total",
    ...(s.mathProperty ? { math_property: s.mathProperty } : {}),
    ...(s.properties?.length ? { properties: s.properties } : {}),
  };
}

/** One insight as the body of PostHog's insight create call (the dashboard id is filled in by the owner). */
export function toPostHogInsight(d: DashboardDef, i: InsightDef): Record<string, unknown> {
  const common = {
    dateRange: d.dashboard.dateRange,
    filterTestAccounts: d.commonFilters.filterTestAccounts,
    properties: d.commonFilters.properties,
  };
  const source =
    i.kind === "trends"
      ? {
          kind: "TrendsQuery",
          series: (i.series ?? []).map(eventsNode),
          interval: i.interval ?? "day",
          ...(i.breakdown ? { breakdownFilter: { breakdown: i.breakdown.property, breakdown_type: i.breakdown.type } } : {}),
          ...common,
        }
      : {
          kind: "FunnelsQuery",
          series: (i.steps ?? []).map(eventsNode),
          funnelsFilter: { funnelWindowInterval: i.conversionWindow?.value ?? 14, funnelWindowIntervalUnit: i.conversionWindow?.unit ?? "day" },
          ...common,
        };
  return { name: i.name, description: i.description, tags: d.dashboard.tags, query: { kind: "InsightVizNode", source } };
}

export function toPostHogPayloads(d: DashboardDef): { dashboard: Record<string, unknown>; insights: Record<string, unknown>[] } {
  return {
    dashboard: { name: d.dashboard.name, description: d.dashboard.description, tags: d.dashboard.tags, pinned: d.dashboard.pinned },
    insights: d.insights.map((i) => toPostHogInsight(d, i)),
  };
}

const invokedDirectly = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const d = loadDashboard();
  if (process.argv.includes("--summary")) {
    for (const i of d.insights) process.stdout.write(`${i.id.padEnd(28)} ${i.kind.padEnd(7)} ${(i.series ?? i.steps ?? []).map((s) => s.event).join(" -> ")}\n`);
  } else {
    process.stdout.write(`${JSON.stringify(toPostHogPayloads(d), null, 2)}\n`);
  }
}
