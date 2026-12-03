"use client";
// The coach voice settings (phase-10 plan §4.8 "Coach voice", interface check §2.3): "Read coach lines aloud" and the
// voice speed live in the synced Sounds section (`prefs.sound.coachVoice`, `prefs.sound.voiceRate` 0.9 / 1 / 1.2).
// P7's coach panel (features/coach/CoachAnswerActions.tsx) and P3's narration (features/review/narration.ts) read them
// here. Without the app-wide store (`account-v3` off) the result is the pre-P10 behaviour: voice offered, speed 1.
//
// Also the Settings › Sounds helpers: whether this browser has an English voice (voices load asynchronously, so the
// answer can change on `voiceschanged`) and the sample line.
import { peekAppPrefsStore, usePrefs } from "@/lib/prefs/store";

export interface CoachVoiceSettings {
  /** "Read coach lines aloud". */
  enabled: boolean;
  /** Speech-rate multiplier. */
  rate: number;
}

export const PRE_P10_VOICE: CoachVoiceSettings = { enabled: true, rate: 1 };

function settingsOf(sound: { coachVoice: boolean; voiceRate: string } | undefined): CoachVoiceSettings {
  if (!sound) return PRE_P10_VOICE;
  const rate = Number(sound.voiceRate);
  return {
    enabled: sound.coachVoice,
    rate: Number.isFinite(rate) && rate > 0 ? rate : 1,
  };
}

/** A non-React read (the narration controller applies the rate when it speaks). */
export function coachVoiceSettings(): CoachVoiceSettings {
  const store = peekAppPrefsStore();
  return store ? settingsOf(store.getState().prefs.sound) : PRE_P10_VOICE;
}

/** The React read (re-renders when the setting changes on any device). */
export function useCoachVoiceEnabled(): boolean {
  return usePrefs((p) => p.sound.coachVoice);
}

/** The sample the Settings test button speaks. */
export const VOICE_SAMPLE = "Nice. That knight jump wins the pawn on e5.";

type Synth = Pick<SpeechSynthesis, "getVoices" | "speak" | "cancel">;

function synth(): Synth | null {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return null;
  return window.speechSynthesis;
}

/** Whether `speechSynthesis` exists and offers an English voice (call again after `voiceschanged`). */
export function hasEnglishVoice(s: Synth | null = synth()): boolean {
  if (!s) return false;
  try {
    return s.getVoices().some((v) => /^en(-|_|$)/i.test(v.lang));
  } catch {
    return false;
  }
}

/** Speaks the sample at the given rate and volume (0-100). Resolves false when nothing can speak. */
export function speakSample(rate: number, volume: number, s: Synth | null = synth()): Promise<boolean> {
  if (!s || typeof SpeechSynthesisUtterance === "undefined" || volume <= 0) return Promise.resolve(false);
  return new Promise((resolve) => {
    try {
      s.cancel();
      const u = new SpeechSynthesisUtterance(VOICE_SAMPLE);
      u.lang = "en-GB";
      u.rate = rate;
      u.volume = Math.max(0, Math.min(1, volume / 100));
      u.onend = () => resolve(true);
      u.onerror = () => resolve(false);
      s.speak(u);
    } catch {
      resolve(false);
    }
  });
}
