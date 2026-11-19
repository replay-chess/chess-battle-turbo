// /dev/ui/coach plays every §4.9 state through the real stream path: each state's scripted transport answers the
// question the state sends (CoachDemo's `demoQuestion`), `runCoachRequest` reads it with `readSse` and the real
// reducer moves the screen. The expected end phase per state is the plan's (§4.2.3).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEMO_STATES, DEMO_TYPED_QUESTION, fixtureContext, g01PlyView, G01_GAME_REF, type DemoState } from "@/features/coach/fixtures";
import { coachReducer, initCoach, type CoachState } from "@/features/coach/coachMachine";
import { runCoachRequest } from "@/features/coach/useCoachStream";
import { demoQuestion, demoScript, demoTransport, type CoachDemoProps } from "./demo-script";

const EXPECTED: Record<DemoState, CoachState["phase"]> = {
  suggested: "suggested",
  explain: "explain",
  typing: "typing",
  streaming: "answered",
  stopped: "stopped",
  error: "fallback",
  ratelimit: "ratelimit",
  paywall: "paywall",
  not_ready: "not_ready",
  offline: "offline",
  in_flight: "answered",
};

async function play(state: DemoState, extra: Partial<CoachDemoProps> = {}): Promise<{ s: CoachState; phases: string[] }> {
  const p: CoachDemoProps = { state, reason: "trial_used", fallback: "upstream", quota: null, scope: "game", history: 0, stress: false, ...extra };
  const now = Date.now();
  const context = fixtureContext({ scope: "game", history: p.history, quota: p.quota ?? "ok", analysis: state === "not_ready" ? "running" : "done", now });
  const plyView = g01PlyView({ explain: state === "explain", legend: true });
  let s = initCoach({
    scope: "game",
    gameRef: G01_GAME_REF,
    threadRef: context.thread?.ref ?? null,
    plyView,
    analysisStatus: context.analysis.status,
    quota: context.quota,
    explain: plyView.explain !== null,
    online: state !== "offline",
    draft: state === "typing" ? DEMO_TYPED_QUESTION : undefined,
    now,
  });
  const phases: string[] = [s.phase];
  const transport = demoTransport(demoScript(p), () => context);
  const q = demoQuestion(state);
  if (q) s = coachReducer(s, { type: "ASK", clientId: "5c7f4a5e-0b3c-4a77-9d6a-2f1f8b9c0d1e", now, ask: { kind: "typed", question: q } });
  let sent = 0;
  for (let guard = 0; guard < 6; guard++) {
    if (s.request && s.request.seq > sent) {
      sent = s.request.seq;
      await runCoachRequest(s.request, {
        transport,
        dispatch: (a) => {
          s = coachReducer(s, a);
          phases.push(s.phase);
        },
        signal: new AbortController().signal,
        now: () => now,
        wait: async () => undefined,
      });
      continue;
    }
    if (s.phase === "in_flight") {
      s = coachReducer(s, { type: "TICK", now: now + 60_000 });
      phases.push(s.phase);
      continue;
    }
    break;
  }
  return { s, phases };
}

describe("/dev/ui/coach plays every state through the real stream path", () => {
  for (const state of DEMO_STATES) {
    it(state, async () => {
      const { s, phases } = await play(state);
      assert.equal(s.phase, EXPECTED[state], `${state}: ${phases.join(" → ")}`);
      if (state === "streaming") assert.ok(phases.includes("streaming") && phases.includes("thinking"), phases.join(" → "));
      if (state === "in_flight") assert.ok(phases.filter((x) => x === "in_flight").length >= 2, phases.join(" → "));
      if (state === "stopped") assert.ok(s.entries.some((e) => e.type === "turn" && e.status === "stopped" && e.sentences.length === 2));
      if (state === "typing") assert.equal(s.draft, DEMO_TYPED_QUESTION);
    });
  }

  it("paywall reasons, fallback reasons and quota scopes reach their own copy", async () => {
    for (const reason of ["trial_used", "expired", "payment_failed"] as const) {
      const { s } = await play("paywall", { reason });
      assert.equal(s.paywall?.reason, reason);
    }
    for (const fallback of ["unverified", "upstream", "engine_unavailable", "refusal", "paused"] as const) {
      const { s } = await play("error", { fallback });
      const turn = s.entries.find((e) => e.type === "turn");
      assert.equal(turn?.type === "turn" ? turn.fallback?.reason : null, fallback);
    }
    for (const quota of ["day", "month", "trial", "trial_day", "cost"] as const) {
      const { s } = await play("ratelimit", { quota });
      assert.equal(s.phase, "ratelimit");
      assert.equal(s.limit?.kind, "fair_use");
    }
  });
});
