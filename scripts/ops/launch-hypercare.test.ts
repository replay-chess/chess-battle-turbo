// ops/posthog/launch-hypercare.json (phase-13 plan §10.1, build plan P13-I): every insight is filtered to
// app_env = production with internal and synthetic persons excluded, every event and event property exists in the
// analytics registry (packages/analytics/src/events), and the PostHog payloads built from it have the query shape the
// insight API takes. Offline: nothing here calls PostHog.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { EVENTS } from "../../packages/analytics/src/index";
import { loadDashboard, toPostHogPayloads, type SeriesDef } from "./posthog-dashboard";

const PERSON_PROPERTIES = new Set(["legacy_user", "is_internal", "is_synthetic"]);
const SUPER_PROPERTIES = new Set(["app_env"]);

type Shape = Record<string, unknown>;
function shapeOf(event: string): Shape | null {
  const schema = (EVENTS as Record<string, unknown>)[event] as { shape?: Shape } | undefined;
  return schema?.shape ?? null;
}

describe("Launch hypercare dashboard definition", () => {
  const d = loadDashboard();

  test("the dashboard covers plan §10.1: the counts and the three ARCH §3.4.3 funnels", () => {
    assert.equal(d.dashboard.name, "Launch hypercare");
    const events = new Set(d.insights.flatMap((i) => [...(i.series ?? []), ...(i.steps ?? [])].map((s) => s.event)));
    for (const e of [
      "auth_signin_completed",
      "onb_completed",
      "checkout_started",
      "trial_started",
      "subscription_activated",
      "paywall_shown",
      "analysis_ready",
      "coach_answer_completed",
      "reconnect",
      "system_legacy_migrated",
      "landing_viewed",
      "review_summary_viewed",
      "train_session_completed",
    ])
      assert.ok(events.has(e), e);
    assert.ok(d.insights.some((i) => i.breakdown?.property === "legacy_user" && i.breakdown.type === "person"));
    for (const id of ["funnel-acquisition", "funnel-trial-conversion", "funnel-activation-review", "funnel-activation-training"])
      assert.ok(d.insights.some((i) => i.id === id && i.kind === "funnel"), id);
    assert.deepEqual(d.annotations, ["Launch freeze", "Launch opened", "Rollback R1", "Release <sha>"]);
  });

  test("production only, internal and synthetic users excluded, on every insight", () => {
    const f = d.commonFilters;
    assert.equal(f.filterTestAccounts, true);
    assert.deepEqual(f.properties.find((p) => p.key === "app_env"), { key: "app_env", type: "event", operator: "exact", value: ["production"] });
    for (const k of ["is_internal", "is_synthetic"]) assert.deepEqual(f.properties.find((p) => p.key === k), { key: k, type: "person", operator: "is_not", value: ["true"] });
    const payloads = toPostHogPayloads(d);
    assert.equal(payloads.insights.length, d.insights.length);
    for (const p of payloads.insights) {
      const source = (p.query as { kind: string; source: Record<string, unknown> }).source;
      assert.equal((p.query as { kind: string }).kind, "InsightVizNode");
      assert.ok(source.kind === "TrendsQuery" || source.kind === "FunnelsQuery");
      assert.equal(source.filterTestAccounts, true);
      assert.deepEqual(source.properties, f.properties);
      assert.ok(Array.isArray(source.series) && (source.series as unknown[]).length > 0);
      for (const s of source.series as Record<string, unknown>[]) assert.equal(s.kind, "EventsNode");
      if (source.kind === "FunnelsQuery") assert.ok((source.series as unknown[]).length >= 2);
    }
  });

  test("every event and event property exists in the analytics registry", () => {
    const checkSeries = (s: SeriesDef, where: string) => {
      const shape = shapeOf(s.event);
      assert.ok(shape, `${where}: event ${s.event} is not registered in packages/analytics`);
      if (s.mathProperty) assert.ok(s.mathProperty in shape, `${where}: ${s.event} has no property ${s.mathProperty}`);
      for (const p of s.properties ?? []) {
        assert.equal(p.type, "event");
        assert.ok(p.key in shape, `${where}: ${s.event} has no property ${p.key}`);
      }
    };
    for (const i of d.insights) {
      const series = [...(i.series ?? []), ...(i.steps ?? [])];
      series.forEach((s, n) => checkSeries(s, `${i.id}[${n}]`));
      if (i.breakdown?.type === "event") {
        // At least one series carries the breakdown property (PostHog shows "none" for the others).
        assert.ok(series.some((s) => i.breakdown!.property in (shapeOf(s.event) ?? {})), `${i.id}: breakdown ${i.breakdown.property}`);
      }
      if (i.breakdown?.type === "person") assert.ok(PERSON_PROPERTIES.has(i.breakdown.property), i.id);
    }
    for (const p of d.commonFilters.properties) assert.ok(p.type === "person" ? PERSON_PROPERTIES.has(p.key) : SUPER_PROPERTIES.has(p.key), p.key);
  });

  test("the definition carries no secrets, no Anthropic and no personal data", () => {
    const text = JSON.stringify(d);
    assert.doesNotMatch(text, /phc_|phx_|@[a-z0-9-]+\.[a-z]{2,}/i);
    assert.doesNotMatch(text, /anthropic/i);
  });
});
