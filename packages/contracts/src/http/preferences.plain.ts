// The zod-free half of P10's preference sections (phase-10 plan §7.2 PreferencesV1, §4.6-4.10; api-perf AP-12): the
// option lists and defaults the Settings screens, the board, the sound engine and the pre-paint bootstrap read
// synchronously without zod. preferences.ts builds `PreferencesV1` from these. This module imports nothing
// (preferences.plain.test.ts scans its source). The notifications lists are in ./notifications.plain.ts.

export const BOARD_THEMES = ["graphite", "walnut", "sage", "contrast"] as const;
export const BOARD_COORDS = ["off", "outside", "inside"] as const;
export const BOARD_ORIENTATIONS = ["auto", "white"] as const;
export const BOARD_INPUTS = ["click", "drag", "both"] as const;
export const BOARD_PREMOVES = ["off", "one", "three"] as const;

export const BOARD_DEFAULTS = {
  theme: "graphite",
  coords: "inside",
  lastMove: true,
  legalMoves: true,
  orientation: "auto",
  input: "both",
  premove: "one",
  autoQueen: false,
  tapConfirm: false,
} as const satisfies {
  theme: (typeof BOARD_THEMES)[number];
  coords: (typeof BOARD_COORDS)[number];
  lastMove: boolean;
  legalMoves: boolean;
  orientation: (typeof BOARD_ORIENTATIONS)[number];
  input: (typeof BOARD_INPUTS)[number];
  premove: (typeof BOARD_PREMOVES)[number];
  autoQueen: boolean;
  tapConfirm: boolean;
};

export const PIECE_SETS = ["replaychess"] as const;
export const PIECE_SHADOWS = ["classic", "flat"] as const;
export const PIECE_SIZES = ["standard", "large"] as const;
export const PIECE_ANIMATIONS = ["off", "fast", "normal"] as const;

export const PIECES_DEFAULTS = {
  set: "replaychess",
  shadow: "classic",
  size: "standard",
  animation: "normal",
  materialDiff: true,
} as const satisfies {
  set: (typeof PIECE_SETS)[number];
  shadow: (typeof PIECE_SHADOWS)[number];
  size: (typeof PIECE_SIZES)[number];
  animation: (typeof PIECE_ANIMATIONS)[number];
  materialDiff: boolean;
};

/** Coach voice speeds (strings, so the select values round-trip unchanged). */
export const VOICE_RATES = ["0.9", "1", "1.2"] as const;

export const SOUND_DEFAULTS = {
  volume: 60,
  board: true,
  lowTimeTick: true,
  coachVoice: true,
  voiceRate: "1",
} as const satisfies { volume: number; board: boolean; lowTimeTick: boolean; coachVoice: boolean; voiceRate: (typeof VOICE_RATES)[number] };

export const APPEARANCE_THEMES = ["light", "dark", "system"] as const;
export const MOTION_MODES = ["system", "reduce", "full"] as const;
export const LANGUAGES = ["en"] as const;

export const APPEARANCE_DEFAULTS = {
  theme: "system",
  dimBoardInDark: true,
  motion: "system",
  language: "en",
  singleKeyShortcuts: true,
} as const satisfies {
  theme: (typeof APPEARANCE_THEMES)[number];
  dimBoardInDark: boolean;
  motion: (typeof MOTION_MODES)[number];
  language: (typeof LANGUAGES)[number];
  singleKeyShortcuts: boolean;
};

/** The sections of `PreferencesV1` in document order (`play` is P9's). */
export const PREFS_SECTIONS = ["board", "pieces", "sound", "appearance", "notifications", "play"] as const;
export type PrefsSectionName = (typeof PREFS_SECTIONS)[number];

/** The cookie that tells `PrefsBootstrap` which prefs version this browser already holds (§5.2). */
export const PREFS_VERSION_COOKIE = "rc_pv";
/** Unsynced patches survive reloads here (§5.2 "Saved on this device"). */
export const PREFS_PENDING_STORAGE_KEY = "rc:prefs:pending";
/** The settings save pill's "SAVED · SYNCED" time on screen. */
export const PREFS_SAVED_PILL_MS = 2_600;
/** Failed PATCH retries before "Couldn't sync". */
export const PREFS_SYNC_RETRY_MS = [1_000, 3_000, 9_000] as const;

/** Quiet hours v1 (fixed window; only `enabled` is a choice). Mirrors notifications.plain.ts QUIET_START / QUIET_END. */
const QUIET_DEFAULTS = { enabled: true, start: "22:00", end: "08:00" } as const;

/**
 * The defaults of every P10 section as a plain object (what `PreferencesV1.parse({})` returns, minus `play`):
 * the store's first state and the demo fixtures, without zod. preferences.test.ts asserts both agree.
 */
export function prefsSectionDefaults() {
  return {
    board: { ...BOARD_DEFAULTS },
    pieces: { ...PIECES_DEFAULTS },
    sound: { ...SOUND_DEFAULTS },
    appearance: { ...APPEARANCE_DEFAULTS },
    notifications: {
      channels: {
        challenge: { push: true, email: false },
        tournament_start: { push: true, email: true },
        tournament_new: { push: false, email: false },
        review_ready: { push: true, email: false },
        mistakes_due: { push: true, email: false },
        weekly_progress: { push: false, email: true },
        product_news: { push: false, email: false },
      },
      reminderTime: "19:00",
      quietHours: { ...QUIET_DEFAULTS },
    },
  } as const;
}

/**
 * Settings › Training (phase-10 §4.18, §7.2 W8): the choices the screen offers. They sit inside the ranges P5's
 * `TrainPrefsPatch` accepts (cap 5–30, new per day 0–30, release 5–12, day start 0–6), which stay as P5 wrote them so
 * P5's writers and tests keep working; `newPerDay ≤ bankDailyCap` is P5's route check
 * (`validation_failed {reason:"new_per_day_above_cap"}`). Writes go through P5's `PATCH /api/train/prefs` (D15).
 */
export const TRAIN_SETTINGS_OPTIONS = {
  bankDailyCap: [5, 10, 15, 20, 25, 30],
  newPerDay: { min: 0, max: 10 },
  releaseHour: { min: 6, max: 12 },
  dayStartHour: { min: 0, max: 6 },
} as const;
