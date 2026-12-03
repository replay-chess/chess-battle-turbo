"use client";
// The app's one sound engine (phase-10 plan §4.8, §5.2 "Sounds tests", §13 WP2.5): a tab-wide singleton over P2's
// decoded sound bank (features/game/sound/sounds.ts) that applies the synced Sounds settings to every cue:
//
//   master volume  `prefs.sound.volume` (0-100) scales every cue; 0 = muted (tests are silent, cues are skipped)
//   board sounds   `prefs.sound.board` gates the game's move/capture/check/… cues
//   low-time tick  `prefs.sound.lowTimeTick` gates the 10-second warning
//
// The settings come from the app-wide preferences store (lib/prefs/store.ts) once <PrefsBootstrap> mounted it, i.e.
// only with `account-v3` on. Without it the engine applies volume 1 and every switch on, so the game sounds exactly
// as before Phase 10 (the screen's own sound toggle, `M`, still applies on top in useGameSounds).
//
// Autoplay detection (§4.8 `autoplay_blocked`): a shared AudioContext created without a gesture starts "suspended"
// where the browser holds sound back; `state()` reports it and `resume()` (from the "Turn sound on" click) unlocks it.
import { getSoundBank } from "@/features/game/sound/sounds";
import type { SoundName } from "@/features/game/sound/events";
import { peekAppPrefsStore } from "@/lib/prefs/store";

export type SoundChannel = "board" | "lowTime" | "test";
export type EngineState = "running" | "suspended" | "unavailable";

/** Settings the engine applies (the synced Sounds section, or the pre-P10 behaviour without the app store). */
export interface EngineSettings {
  volume: number;
  board: boolean;
  lowTimeTick: boolean;
}

export const PRE_P10_SETTINGS: EngineSettings = {
  volume: 100,
  board: true,
  lowTimeTick: true,
};

/** The gain multiplier of a 0-100 volume. */
export function volumeGain(volume: number): number {
  if (!Number.isFinite(volume)) return 1;
  return Math.max(0, Math.min(100, volume)) / 100;
}

/** Whether a cue of `channel` plays under `settings`, and at which gain. */
export function cueGain(settings: EngineSettings, channel: SoundChannel, gain = 1): number {
  if (channel === "board" && !settings.board) return 0;
  if (channel === "lowTime" && !settings.lowTimeTick) return 0;
  return Math.max(0, Math.min(1, gain)) * volumeGain(settings.volume);
}

type CtxCtor = new () => AudioContext;

export interface SoundEngineDeps {
  settings(): EngineSettings;
  bank(): {
    unlocked: boolean;
    unlock(): Promise<void>;
    play(name: SoundName, gain?: number): void;
  };
  audioContext(): AudioContext | null;
}

export class SoundEngine {
  private ctx: AudioContext | null | undefined = undefined;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly deps: SoundEngineDeps) {}

  settings(): EngineSettings {
    return this.deps.settings();
  }

  /** The shared context's state (created lazily, without a gesture: "suspended" means the browser holds sound back). */
  state(): EngineState {
    const ctx = this.context();
    if (!ctx) return "unavailable";
    return ctx.state === "running" ? "running" : "suspended";
  }

  private context(): AudioContext | null {
    if (this.ctx !== undefined) return this.ctx;
    this.ctx = this.deps.audioContext();
    this.ctx?.addEventListener?.("statechange", () => this.emit());
    return this.ctx;
  }

  /** "Turn sound on": resumes the shared context and unlocks the bank (call from a click). */
  async resume(): Promise<EngineState> {
    const ctx = this.context();
    try {
      await ctx?.resume();
    } catch {
      // A refused resume keeps the banner.
    }
    void this.deps.bank().unlock();
    this.emit();
    return this.state();
  }

  /** The first gesture of a page: start loading the files (P2's unlock). */
  unlock(): Promise<void> {
    return this.deps.bank().unlock();
  }

  get unlocked(): boolean {
    return this.deps.bank().unlocked;
  }

  /** A game cue: skipped when its switch is off or the volume is 0, else scaled by the master volume. */
  play(name: SoundName, gain = 1, channel: SoundChannel = "board"): boolean {
    const g = cueGain(this.settings(), channel, gain);
    if (g <= 0) return false;
    this.deps.bank().play(name, g);
    return true;
  }

  /** A Settings test button: waits for the files (the click is the gesture), then plays at the master volume. */
  async test(name: SoundName): Promise<boolean> {
    if (volumeGain(this.settings().volume) <= 0) return false;
    await this.deps.bank().unlock();
    return this.play(name, 1, "test");
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }
}

/** The synced Sounds section when the app store exists (account-v3), else the pre-P10 behaviour. */
export function appEngineSettings(): EngineSettings {
  const store = peekAppPrefsStore();
  if (!store) return PRE_P10_SETTINGS;
  const s = store.getState().prefs.sound;
  return { volume: s.volume, board: s.board, lowTimeTick: s.lowTimeTick };
}

function browserAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    AudioContext?: CtxCtor;
    webkitAudioContext?: CtxCtor;
  };
  const Ctor = w.AudioContext ?? w.webkitAudioContext;
  if (!Ctor) return null;
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

let engine: SoundEngine | null = null;

/** The tab's engine. */
export function getSoundEngine(): SoundEngine {
  engine ??= new SoundEngine({
    settings: appEngineSettings,
    bank: getSoundBank,
    audioContext: browserAudioContext,
  });
  return engine;
}
