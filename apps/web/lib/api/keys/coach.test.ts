// The coach keys (phase-07 plan §5.1, D20): ply-free contexts, one entry per game, a shared prefix for quota patches.
import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { qk } from "./index";

test("D20 shapes: the context key has no ply", () => {
  assert.deepEqual(qk.coach.context({ scope: "game", gameRef: "cm3k9x2p10007slzpqa8hd4fe" }), [
    "coach",
    "context",
    "game",
    "cm3k9x2p10007slzpqa8hd4fe",
  ]);
  assert.deepEqual(qk.coach.context({ scope: "general" }), ["coach", "context", "general"]);
  assert.deepEqual(qk.coach.thread("cm3k9x2p10007slzpqa8hd4ff"), ["coach", "thread", "cm3k9x2p10007slzpqa8hd4ff"]);
  assert.deepEqual(qk.coach.message("cm3k9x2p10007slzpqa8hd4fg"), ["coach", "message", "cm3k9x2p10007slzpqa8hd4fg"]);
  assert.deepEqual(qk.coach.suggestions("general"), ["coach", "suggestions", "general"]);
  assert.deepEqual(qk.coach.contexts(), ["coach", "context"]);
});

test("the quota patch reaches every context (game and general) through the contexts() prefix, nothing else", () => {
  const qc = new QueryClient();
  const game = qk.coach.context({ scope: "game", gameRef: "cm3k9x2p10007slzpqa8hd4fe" });
  const general = qk.coach.context({ scope: "general" });
  const thread = qk.coach.thread("cm3k9x2p10007slzpqa8hd4ff");
  qc.setQueryData(game, { quota: { remainingToday: 3 } });
  qc.setQueryData(general, { quota: { remainingToday: 3 } });
  qc.setQueryData(thread, { pages: [] });
  qc.setQueriesData<{ quota: { remainingToday: number } }>({ queryKey: qk.coach.contexts() }, (d) =>
    d ? { ...d, quota: { remainingToday: 2 } } : d,
  );
  assert.deepEqual(qc.getQueryData(game), { quota: { remainingToday: 2 } });
  assert.deepEqual(qc.getQueryData(general), { quota: { remainingToday: 2 } });
  assert.deepEqual(qc.getQueryData(thread), { pages: [] });
  qc.clear();
});

test("two key moments of one game share one context entry", () => {
  const a = qk.coach.context({ scope: "game", gameRef: "cm3k9x2p10007slzpqa8hd4fe" });
  const b = qk.coach.context({ scope: "game", gameRef: "cm3k9x2p10007slzpqa8hd4fe" });
  assert.equal(JSON.stringify(a), JSON.stringify(b));
});
