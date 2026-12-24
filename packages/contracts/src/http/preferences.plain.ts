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
  /** Vibration on moves and results (the native apps; a browser ignores it). */
  haptics: true,
} as const satisfies {
  volume: number;
  board: boolean;
  lowTimeTick: boolean;
  coachVoice: boolean;
  voiceRate: (typeof VOICE_RATES)[number];
  haptics: boolean;
};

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

/**
 * The person's answer to the AI coach question (docs/native R16; 12-toolchain-and-stores.md §8 item 2): may their
 * question and game facts go to the AI provider. `unset` = never asked. The answer keeps the version of the text it was
 * given to and the time (set by the server). A native app must have `allowed` for the current version before it asks the
 * coach (403 `forbidden`, reason `ai_permission_required`); the web is asked only with COACH_AI_PERMISSION=everyone.
 */
export const AI_PERMISSIONS = ["unset", "allowed", "declined"] as const;
export type AiPermission = (typeof AI_PERMISSIONS)[number];
/** Raise it when what is sent, or who receives it, changes: every earlier answer is then asked again. */
export const AI_PERMISSION_VERSION = 1;

export const AI_DEFAULTS = { permission: "unset", version: 0, at: null } as const satisfies {
  permission: AiPermission;
  version: number;
  at: string | null;
};

/** True when the stored answer allows sending to the AI provider under the current text. */
export function aiAllowed(ai: { permission?: unknown; version?: unknown } | null | undefined): boolean {
  return ai?.permission === "allowed" && typeof ai.version === "number" && ai.version >= AI_PERMISSION_VERSION;
}

/**
 * May the review-text job send this member's game to the AI provider? It runs in the background, with no client to look
 * at, so it reads the stored `prefs.ai` document: `declined` is always a no; `allowed` a yes; no answer is a no for an
 * account made in a native app (the stored mark `ai.app`, never on the wire: lib/auth/account-created.ts) and, with
 * COACH_AI_PERMISSION=everyone, for every account. A web account that was never asked keeps its text as before.
 */
export function aiBackgroundAllowed(stored: unknown, everyone: boolean): boolean {
  const ai = (typeof stored === "object" && stored !== null ? stored : {}) as { permission?: unknown; version?: unknown; app?: unknown };
  if (ai.permission === "declined") return false;
  return aiAllowed(ai) || !(everyone || ai.app === true);
}

/** COACH_AI_PERMISSION (web and worker): `native` (default) asks in the native apps only, `everyone` every member. */
export function aiPermissionForEveryone(env: Readonly<Record<string, string | undefined>>): boolean {
  return env.COACH_AI_PERMISSION?.trim().toLowerCase() === "everyone";
}

/** The sections of `PreferencesV1` in document order (`play` is P9's). */
export const PREFS_SECTIONS = ["board", "pieces", "sound", "appearance", "notifications", "ai", "play"] as const;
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
    ai: { ...AI_DEFAULTS },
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
