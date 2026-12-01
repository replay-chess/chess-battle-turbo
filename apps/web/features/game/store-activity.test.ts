// features/game/store.ts `bindGameActivity` (phase-11 plan §5.1 "Live-game signal", D13; NEXT_PUBLIC_PWA_V3): a game
// the viewer plays is the tab's live game until it ends or its screen goes; the end of a game played here marks
// firstGameDone; spectating and demo games never count. node:test runs each file in its own process, so the switch is
// set before the modules load.
process.env.NEXT_PUBLIC_PWA_V3 = "on";
import assert from "node:assert/strict";
import { test } from "node:test";

test("live while played, cleared at the end or on unmount; firstGameDone only after a game played here", async () => {
  const { buildTranscript } = await import("@repo/game-core/testing/scenarios");
  const { replayTranscript } = await import("@repo/game-core/testing/harness");
  const { bindGameActivity, createGameStore } = await import("./store");
  const { useActivity, resetActivity } = await import("@/lib/system/activity");
  resetActivity();

  const { store: base } = replayTranscript(buildTranscript("your_move"));
  const store = createGameStore(base.state, { joined: true, conn: "live", now: 0 });
  const ref = base.state.ref;
  assert.equal(base.state.you.role, "player");

  const unbind = bindGameActivity(store, "local");
  assert.equal(useActivity.getState().liveGameRef, ref);
  // The game ends while the screen watches it.
  store.setState({ ...store.getState(), state: { ...store.getState().state, phase: "ended" } });
  assert.equal(useActivity.getState().liveGameRef, null);
  assert.equal(useActivity.getState().firstGameDone, true);
  unbind();

  // Unmount mid-game clears the ref; an ended game opened later does not mark anything.
  resetActivity();
  const live = createGameStore(base.state, { joined: true, conn: "live", now: 0 });
  const unbindLive = bindGameActivity(live, "live");
  assert.equal(useActivity.getState().liveGameRef, ref);
  unbindLive();
  assert.equal(useActivity.getState().liveGameRef, null);
  const ended = createGameStore({ ...base.state, phase: "ended" }, { joined: true, conn: "live", now: 0 });
  bindGameActivity(ended, "live")();
  assert.equal(useActivity.getState().firstGameDone, false);

  // Spectators and demo games never count.
  const watching = createGameStore({ ...base.state, you: { role: "spectator" } }, { joined: true, conn: "live", now: 0 });
  bindGameActivity(watching, "live");
  assert.equal(useActivity.getState().liveGameRef, null);
  bindGameActivity(createGameStore(base.state, { joined: true, conn: "live", now: 0 }), "demo");
  assert.equal(useActivity.getState().liveGameRef, null);
});
