"use client";
// Settings › Sounds and voice (phase-10 plan §4.8; board DR/V4SettingsSounds, states default | autoplay_blocked |
// muted, plus "no voice"). Master volume, board sounds, low-time tick, the coach voice and its speed (synced leaves),
// and local test buttons through the app's sound engine (lib/sound/engine.ts) and `speechSynthesis` (lib/sound/voice.ts):
// no requests. A browser that holds sound back shows the "Turn sound on" banner and the tests wait for it.
import { useEffect, useState, useSyncExternalStore } from "react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";
import { SwitchRow } from "@/components/ui/switch";
import { usePrefs, useSetPref } from "@/lib/prefs/store";
import { getSoundEngine, type EngineState } from "@/lib/sound/engine";
import { hasEnglishVoice, speakSample } from "@/lib/sound/voice";
import type { SoundName } from "@/features/game/sound/events";
import { SavePill } from "./SavePill";
import { Volume2 } from "lucide-react";
import { SettingGroup, SettingRow, SettingsDetail } from "./SettingsDetail";
import { trackSettings } from "./telemetry";

export type SoundsState = "default" | "autoplay_blocked" | "muted";

/** The status note under the tests (§4.8). */
export function soundsNote(state: SoundsState, volume: number, playing: boolean): string {
  if (state === "muted" || volume <= 0) return "Master volume is off, so tests are silent.";
  if (state === "autoplay_blocked") return "Tap 'Turn sound on' first.";
  return playing ? `Playing at ${volume}%.` : "Tap a sound to hear it at your volume.";
}

const TESTS: {
  key: "move" | "capture" | "check" | "low_time" | "game_end" | "voice";
  label: string;
  sound: SoundName | null;
}[] = [
  { key: "move", label: "Move", sound: "move" },
  { key: "capture", label: "Capture", sound: "capture" },
  { key: "check", label: "Check", sound: "check" },
  { key: "low_time", label: "Low-time tick", sound: "tenseconds" },
  { key: "game_end", label: "Game end", sound: "game-end" },
  { key: "voice", label: "Coach voice sample", sound: null },
];

function useEngineState(forced?: EngineState): EngineState {
  const engine = getSoundEngine();
  const live = useSyncExternalStore(
    (l) => engine.subscribe(l),
    () => engine.state(),
    () => "running" as EngineState,
  );
  return forced ?? live;
}

function useVoiceAvailable(forced?: boolean): boolean {
  const [ok, setOk] = useState(true);
  useEffect(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      setOk(false);
      return;
    }
    const check = () => setOk(hasEnglishVoice());
    check();
    window.speechSynthesis.addEventListener?.("voiceschanged", check);
    return () => window.speechSynthesis.removeEventListener?.("voiceschanged", check);
  }, []);
  return forced ?? ok;
}

/** The controls (the section and the in-game sheet's sound group share the first three). */
export function SoundLevelControls() {
  const sound = usePrefs((p) => p.sound);
  const set = useSetPref();
  return (
    <>
      <SettingRow
        id="st-volume"
        layout="stacked"
        label="Master volume"
        aside={
          <span className="font-mono text-sm text-cb-text" data-testid="sound-volume-value">
            {sound.volume <= 0 ? "Off" : `${sound.volume}%`}
          </span>
        }
      >
        <Slider
          min={0}
          max={100}
          step={5}
          value={sound.volume}
          aria-label="Master volume"
          aria-valuetext={sound.volume <= 0 ? "Off" : `${sound.volume}%`}
          onChange={(e) => set("sound.volume", Number(e.currentTarget.value))}
          ticks={["Off", "50", "100"]}
          data-testid="sound-volume"
        />
      </SettingRow>
      <SwitchRow
        label="Board sounds"
        description="Moves, captures, check, game end"
        checked={sound.board} onCheckedChange={(v) => set("sound.board", v)} data-testid="sound-board" />
      <SwitchRow
        label="Low-time tick"
        description="Once a second from 0:10"
        checked={sound.lowTimeTick}
        onCheckedChange={(v) => set("sound.lowTimeTick", v)}
        data-testid="sound-low-time"
      />
    </>
  );
}

export function SoundsSection({ forcedState, forcedNoVoice }: { forcedState?: EngineState; forcedNoVoice?: boolean } = {}) {
  const sound = usePrefs((p) => p.sound);
  const set = useSetPref();
  const engineState = useEngineState(forcedState);
  const voiceOk = useVoiceAvailable(forcedNoVoice ? false : undefined);
  const [playing, setPlaying] = useState<string | null>(null);
  const muted = sound.volume <= 0;
  const state: SoundsState = engineState === "suspended" ? "autoplay_blocked" : muted ? "muted" : "default";

  const play = async (t: (typeof TESTS)[number]) => {
    if (muted || state === "autoplay_blocked") return;
    setPlaying(t.key);
    if (t.key !== "game_end") trackSettings("sound_test_played", { sound: t.key });
    try {
      if (t.sound) await getSoundEngine().test(t.sound);
      else await speakSample(Number(sound.voiceRate) || 1, sound.volume);
    } finally {
      setTimeout(() => setPlaying((p) => (p === t.key ? null : p)), 600);
    }
  };

  return (
    <SettingsDetail title="Sounds and voice" icon={Volume2} pill={<SavePill />} testId="settings-section-sounds">
      <div data-testid="sounds-state" data-state={state}>
        {state === "autoplay_blocked" ? (
          <Banner
            tone="warn"
            action={
              <Button
                variant="secondary"
                size="sm"
                onClick={async () => {
                  const next = await getSoundEngine().resume();
                  if (next === "running") trackSettings("sound_unblocked", {});
                }}
                data-testid="sound-turn-on"
              >
                Turn sound on
              </Button>
            }
            className="mt-3"
          >
            Your browser is holding sound back until you tap once on this page.
          </Banner>
        ) : null}
        <SettingGroup title="Volume">
          <SoundLevelControls />
        </SettingGroup>
        <SettingGroup title="Coach voice">
          <SwitchRow
            label="Read coach lines aloud"
            description={voiceOk ? "Text appears first; the voice starts after the line is verified" : "Your browser has no voice for English"}
            checked={sound.coachVoice}
            disabled={!voiceOk}
            onCheckedChange={(v) => set("sound.coachVoice", v)}
            data-testid="sound-coach-voice"
          />
          <SettingRow id="st-rate" label="Voice speed">
            <Segmented
              aria-label="Voice speed"
              value={sound.voiceRate}
              disabled={!voiceOk}
              onValueChange={(v) => set("sound.voiceRate", v)}
              items={[
                { value: "0.9", label: "0.9×" },
                { value: "1", label: "1×" },
                { value: "1.2", label: "1.2×" },
              ]}
              data-testid="sound-voice-rate"
            />
          </SettingRow>
          <div className="flex min-h-14 items-center justify-between gap-4 py-2">
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-body text-cb-text">Never during timed games</span>
              <span className="text-ui text-cb-text-soft">The coach stays silent while clocks run</span>
            </span>
            <span className="font-mono text-label tracking-label text-cb-text-soft">ALWAYS ON</span>
          </div>
        </SettingGroup>
        <SettingGroup title="Test sounds">
          <div className="grid grid-cols-2 gap-2 pt-1 sm:grid-cols-3" data-testid="sound-tests">
            {TESTS.map((t) => (
              <Button
                key={t.key}
                variant="secondary"
                size="md"
                disabled={state === "autoplay_blocked" || (t.sound === null && !voiceOk)}
                onClick={() => void play(t)}
                data-testid={`sound-test-${t.key}`}
              >
                {t.label}
                {playing === t.key ? <span aria-label="Playing" role="img" className="inline-block size-2 rounded-full bg-cb-good" /> : null}
              </Button>
            ))}
          </div>
          <p className="mt-2 mb-0 text-ui text-cb-text-soft" data-testid="sound-note">
            {soundsNote(state, sound.volume, playing !== null)}
          </p>
        </SettingGroup>
      </div>
    </SettingsDetail>
  );
}
