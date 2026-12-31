import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SoundName } from "@/features/game/sound/events";
import { PRE_P10_SETTINGS, SoundEngine, cueGain, volumeGain, type EngineSettings } from "./engine";

function engine(settings: EngineSettings, ctxState: AudioContextState | null = "running") {
  const played: [SoundName, number][] = [];
  let unlocks = 0;
  const ctx = ctxState
    ? ({ state: ctxState, resume: async function (this: { state: string }) { this.state = "running"; }, addEventListener: () => undefined } as unknown as AudioContext)
    : null;
  const e = new SoundEngine({
    settings: () => settings,
    bank: () => ({ unlocked: unlocks > 0, unlock: async () => void (unlocks += 1), play: (n, g) => void played.push([n, g ?? 1]) }),
    audioContext: () => ctx,
  });
  return { e, played, unlocks: () => unlocks };
}

describe("sound engine (phase-10 §4.8)", () => {
  it("volume and switches: master scales, board/low-time gates, 0 is silent", () => {
    assert.equal(volumeGain(60), 0.6);
    assert.equal(cueGain({ volume: 60, board: true, lowTimeTick: true }, "board", 0.5), 0.3);
    assert.equal(cueGain({ volume: 60, board: false, lowTimeTick: true }, "board"), 0);
    assert.equal(cueGain({ volume: 60, board: false, lowTimeTick: true }, "lowTime"), 0.6);
    assert.equal(cueGain({ volume: 60, board: true, lowTimeTick: false }, "lowTime"), 0);
    assert.equal(cueGain({ volume: 0, board: true, lowTimeTick: true }, "test"), 0);
  });

  it("without the app store the engine plays as before P10 (full volume, every switch on)", () => {
    const { e, played } = engine(PRE_P10_SETTINGS);
    assert.equal(e.play("move", 0.8), true);
    assert.deepEqual(played, [["move", 0.8]]);
  });

  it("a muted test is silent; a test unlocks the bank first", async () => {
    const muted = engine({ volume: 0, board: true, lowTimeTick: true });
    assert.equal(await muted.e.test("move"), false);
    assert.deepEqual(muted.played, []);
    const on = engine({ volume: 50, board: false, lowTimeTick: false });
    assert.equal(await on.e.test("capture"), true, "tests ignore the board/low-time switches");
    assert.deepEqual(on.played, [["capture", 0.5]]);
    assert.equal(on.unlocks(), 1);
  });

  it("autoplay detection: a suspended shared context, resumed by Turn sound on; no Web Audio = unavailable", async () => {
    const blocked = engine(PRE_P10_SETTINGS, "suspended");
    assert.equal(blocked.e.state(), "suspended");
    assert.equal(await blocked.e.resume(), "running");
    assert.equal(engine(PRE_P10_SETTINGS, null).e.state(), "unavailable");
  });
});
