"use client";

// /dev/ui/coach (phase-07 plan §4.9): the real CoachScreen on the G-01 fixtures (features/coach/fixtures.ts) with a
// scripted in-memory transport, so the demo makes no request at all. Every state is reached the way the live screen
// reaches it: the context cache is seeded with a fixture context (quota and analysis decide `ratelimit` (fair use) and
// `not_ready` on load), and the states that need a question auto-send one through the real useCoachStream, which reads
// the scripted CO-3 / CO-4 responses (SSE bodies paced like the board: 700 ms thinking, 650 ms per sentence; JSON error
// envelopes for 402 / 409 / 429) with the real `readSse`, `frameAction` and reducer.
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { PlyView } from "@repo/contracts/http/coach";
import { CoachScreen } from "@/features/coach/CoachScreen";
import {
  DEMO_TYPED_QUESTION,
  fixtureContext,
  g01PlyView,
  G01_GAME_REF,
  generalPlyView,
  STRESS_QUESTION,
  stressSuggestions,
} from "@/features/coach/fixtures";
import { CoachRuntimeContext, type CoachRuntime } from "@/features/coach/useCoachStream";
import { qk } from "@/lib/api/keys";
import { demoQuestion, demoScript, demoTransport, type CoachDemoProps } from "./demo-script";

export type { CoachDemoProps };

/** `stress=1`: the longest chips and a three-digit move number in the position label (testing X9). */
function stressPlyView(view: PlyView): PlyView {
  const v = stressSuggestions(view);
  return { ...v, position: { ...v.position, label: "After 118…Bg3 · White to move" } };
}

export function CoachDemo(p: CoachDemoProps) {
  const qc = useQueryClient();
  const [setup] = useState(() => {
    const now = Date.now();
    const scope = p.scope;
    let plyView = scope === "game" ? g01PlyView({ explain: p.state === "explain", legend: true }) : generalPlyView();
    if (p.stress) plyView = stressPlyView(plyView);
    const context = fixtureContext({
      scope,
      history: p.history,
      quota: p.quota ?? "ok",
      analysis: p.state === "not_ready" ? "running" : "done",
      stress: p.stress,
      now,
    });
    if (p.stress && context.game) context.game.openingName = "Sicilian Defense: Najdorf Variation, English Attack";
    const key = scope === "game" ? { scope: "game" as const, gameRef: G01_GAME_REF } : { scope: "general" as const };
    qc.setQueryData(qk.coach.context(key), context);
    if (context.thread) {
      qc.setQueryData(qk.coach.thread(context.thread.ref), { pages: [{ items: context.messages, nextCursor: null }], pageParams: [null] });
    }
    const runtime: CoachRuntime = {
      transport: demoTransport(demoScript(p), () => context),
      demo: true,
      online: p.state === "offline" ? false : undefined,
      flags: { "coach-voice": true, "coach-feedback": true },
      viewer: { name: "knightowl_88", timeZone: "Asia/Kolkata" },
      initialDraft: p.state === "typing" ? (p.stress ? STRESS_QUESTION : DEMO_TYPED_QUESTION) : undefined,
    };
    return { plyView, runtime };
  });
  return (
    <CoachRuntimeContext.Provider value={setup.runtime}>
      <CoachScreen
        scope={p.scope}
        gameRef={p.scope === "game" ? G01_GAME_REF : undefined}
        plyView={setup.plyView}
        initialQ={demoQuestion(p.state)}
        from="direct"
      />
    </CoachRuntimeContext.Provider>
  );
}
