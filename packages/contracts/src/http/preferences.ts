// Synced preferences (phase-09 plan §6.2, §7.1 ME-3a/b, §7.2; interface check §0.19). `PreferencesV1` lives here, not in
// PKG/db/src/json/preferences.ts as the plan sketched: `@repo/contracts` is the leaf package and cannot import
// `@repo/db`, so the DB layer and `@repo/domain` import these schemas from contracts.
//
// P9 owns the `play` section (the hub's remembered choices, R12: `botStrength` lives here, there is no `train`
// section). The other sections belong to P10 (phase-10 plan §7.2), which replaced P9's permissive placeholders with
// their schemas and widened `PreferencesV1Patch` to a deep partial of them (unknown keys are stripped, never refused:
// a client one release ahead keeps working). There is no `training` section: P6 keeps the weakness scope on
// `training_profiles` (P10 interface check §0.5).
import { z } from "zod";
import { IsoDateTime } from "./common";
import { CHANNEL_DEFAULTS, CHANNEL_KEYS, QUIET_END, QUIET_START, REMINDER_TIMES, REMINDER_TIME_DEFAULT, type ChannelKey } from "./notifications.plain";
import {
  AI_DEFAULTS,
  AI_PERMISSIONS,
  AI_PERMISSION_VERSION,
  APPEARANCE_DEFAULTS,
  APPEARANCE_THEMES,
  BOARD_COORDS,
  BOARD_DEFAULTS,
  BOARD_INPUTS,
  BOARD_ORIENTATIONS,
  BOARD_PREMOVES,
  BOARD_THEMES,
  LANGUAGES,
  MOTION_MODES,
  PIECES_DEFAULTS,
  PIECE_ANIMATIONS,
  PIECE_SETS,
  PIECE_SHADOWS,
  PIECE_SIZES,
  SOUND_DEFAULTS,
  VOICE_RATES,
} from "./preferences.plain";

export * from "./preferences.plain";

/** The nine hub time controls ("minutes+increment"), in the hub's display order (V3PlayHub). */
export const TC_PRESET_KEYS = ["1+0", "2+1", "3+0", "3+2", "5+0", "5+3", "10+0", "15+10", "30+0"] as const;
export const TcPreset = z.enum(TC_PRESET_KEYS);
export type TcPreset = z.infer<typeof TcPreset>;

/**
 * Seconds of each preset. Mirrors `TC_PRESETS` of PKG/game-core/src/rules/timeClass.ts (game-core owns the rule; its
 * test asserts both agree, as with limits.ts). Contracts is the leaf package, so the values are repeated here for the
 * wire DTOs and the size tests.
 */
export const TC_PRESET_SECONDS: Readonly<Record<TcPreset, { initialSeconds: number; incrementSeconds: number }>> = {
  "1+0": { initialSeconds: 60, incrementSeconds: 0 },
  "2+1": { initialSeconds: 120, incrementSeconds: 1 },
  "3+0": { initialSeconds: 180, incrementSeconds: 0 },
  "3+2": { initialSeconds: 180, incrementSeconds: 2 },
  "5+0": { initialSeconds: 300, incrementSeconds: 0 },
  "5+3": { initialSeconds: 300, incrementSeconds: 3 },
  "10+0": { initialSeconds: 600, incrementSeconds: 0 },
  "15+10": { initialSeconds: 900, incrementSeconds: 10 },
  "30+0": { initialSeconds: 1_800, incrementSeconds: 0 },
};

/** The hub's four tabs (`/play?tab=`). */
export const PLAY_TABS = ["legend", "bot", "friend", "online"] as const;
export const PlayTab = z.enum(PLAY_TABS);
export type PlayTab = z.infer<typeof PlayTab>;

/** The Bot tab's strength slider stops (V3PlayHub). */
export const BOT_STRENGTHS = [400, 800, 1200, 1600, 2000] as const;
export const BotStrength = z.union([z.literal(400), z.literal(800), z.literal(1200), z.literal(1600), z.literal(2000)]);
export type BotStrength = z.infer<typeof BotStrength>;

/** A colour choice as the hub writes it (the socket and the game API use "w" | "b" | "random"). */
export const ColorChoice = z.enum(["white", "random", "black"]);
export type ColorChoice = z.infer<typeof ColorChoice>;

/** The hub's remembered choices. Every leaf is optional: an absent leaf means "the hub's default". */
export const PlayPrefs = z.object({
  lastTab: PlayTab.optional(),
  tc: TcPreset.optional(),
  botStrength: BotStrength.optional(),
  friendStart: z.enum(["start", "legend"]).optional(),
  friendRated: z.boolean().optional(),
  onlinePosition: z.enum(["legend", "start"]).optional(),
  colorBot: ColorChoice.optional(),
  colorOnline: ColorChoice.optional(),
});
export type PlayPrefs = z.infer<typeof PlayPrefs>;

// ── P10's sections (phase-10 plan §7.2, §4.6-4.10; interface check §0.2) ─────────────────────────────────────────
// They replace P9's five `ForeignSection` placeholders. Every leaf has a default and falls back to it when the stored
// value is invalid (`.catch`), so one bad leaf never resets its section; unknown keys are stripped (a P9-era
// `notifications.timezone` leaf is ignored: `users."timeZone"` is the only stored zone, plan §0.2). The zod-free
// option lists and defaults are in ./preferences.plain.ts (client chunks import that module).
const leaf = <T extends z.ZodType>(schema: T, fallback: z.output<T>) => schema.default(fallback as never).catch(fallback as never);
const enumLeaf = <const V extends readonly [string, ...string[]]>(values: V, fallback: V[number]) => leaf(z.enum(values), fallback as never);

export const BoardPrefs = z.object({
  theme: enumLeaf(BOARD_THEMES, BOARD_DEFAULTS.theme),
  coords: enumLeaf(BOARD_COORDS, BOARD_DEFAULTS.coords),
  lastMove: leaf(z.boolean(), BOARD_DEFAULTS.lastMove),
  legalMoves: leaf(z.boolean(), BOARD_DEFAULTS.legalMoves),
  orientation: enumLeaf(BOARD_ORIENTATIONS, BOARD_DEFAULTS.orientation),
  input: enumLeaf(BOARD_INPUTS, BOARD_DEFAULTS.input),
  premove: enumLeaf(BOARD_PREMOVES, BOARD_DEFAULTS.premove),
  autoQueen: leaf(z.boolean(), BOARD_DEFAULTS.autoQueen),
  tapConfirm: leaf(z.boolean(), BOARD_DEFAULTS.tapConfirm),
});
export type BoardPrefs = z.infer<typeof BoardPrefs>;

export const PiecesPrefs = z.object({
  set: enumLeaf(PIECE_SETS, PIECES_DEFAULTS.set),
  shadow: enumLeaf(PIECE_SHADOWS, PIECES_DEFAULTS.shadow),
  size: enumLeaf(PIECE_SIZES, PIECES_DEFAULTS.size),
  animation: enumLeaf(PIECE_ANIMATIONS, PIECES_DEFAULTS.animation),
  materialDiff: leaf(z.boolean(), PIECES_DEFAULTS.materialDiff),
});
export type PiecesPrefs = z.infer<typeof PiecesPrefs>;

const Volume = z.number().int().min(0).max(100);
export const SoundPrefs = z.object({
  volume: leaf(Volume, SOUND_DEFAULTS.volume),
  board: leaf(z.boolean(), SOUND_DEFAULTS.board),
  lowTimeTick: leaf(z.boolean(), SOUND_DEFAULTS.lowTimeTick),
  coachVoice: leaf(z.boolean(), SOUND_DEFAULTS.coachVoice),
  voiceRate: enumLeaf(VOICE_RATES, SOUND_DEFAULTS.voiceRate),
  haptics: leaf(z.boolean(), SOUND_DEFAULTS.haptics),
});
export type SoundPrefs = z.infer<typeof SoundPrefs>;

export const AppearancePrefs = z.object({
  theme: enumLeaf(APPEARANCE_THEMES, APPEARANCE_DEFAULTS.theme),
  dimBoardInDark: leaf(z.boolean(), APPEARANCE_DEFAULTS.dimBoardInDark),
  motion: enumLeaf(MOTION_MODES, APPEARANCE_DEFAULTS.motion),
  language: enumLeaf(LANGUAGES, APPEARANCE_DEFAULTS.language),
  /** P1's ShortcutsDialog switch, now synced. */
  singleKeyShortcuts: leaf(z.boolean(), APPEARANCE_DEFAULTS.singleKeyShortcuts),
});
export type AppearancePrefs = z.infer<typeof AppearancePrefs>;

const ChannelPair = z.object({ push: z.boolean(), email: z.boolean() });
export type ChannelPair = z.infer<typeof ChannelPair>;
const channel = (key: ChannelKey) =>
  z
    .object({ push: leaf(z.boolean(), CHANNEL_DEFAULTS[key].push), email: leaf(z.boolean(), CHANNEL_DEFAULTS[key].email) })
    .prefault({})
    .catch({ ...CHANNEL_DEFAULTS[key] });

export const NotificationChannels = z.object({
  challenge: channel("challenge"),
  tournament_start: channel("tournament_start"),
  tournament_new: channel("tournament_new"),
  review_ready: channel("review_ready"),
  mistakes_due: channel("mistakes_due"),
  weekly_progress: channel("weekly_progress"),
  product_news: channel("product_news"),
});
export type NotificationChannels = z.infer<typeof NotificationChannels>;

/**
 * A reminder time: one of REMINDER_TIMES, or (test hook `debug-reminder`, plan §7.11) any "HH:MM". The PATCH route
 * refuses a non-product time outside non-production apps (isNonProdApp), so production documents hold the four only.
 */
export const DEBUG_REMINDER_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const ReminderTime = z.union([z.enum(REMINDER_TIMES), z.string().regex(DEBUG_REMINDER_TIME_RE)]);

export const NotificationPrefs = z.object({
  channels: NotificationChannels.prefault({}).catch(() => NotificationChannels.parse({})),
  reminderTime: leaf(ReminderTime, REMINDER_TIME_DEFAULT),
  quietHours: z
    .object({
      enabled: leaf(z.boolean(), true),
      start: leaf(z.literal(QUIET_START), QUIET_START),
      end: leaf(z.literal(QUIET_END), QUIET_END),
    })
    .prefault({})
    .catch({ enabled: true, start: QUIET_START, end: QUIET_END }),
});
export type NotificationPrefs = z.infer<typeof NotificationPrefs>;

/** The AI permission (docs/native R16; preferences.plain.ts AI_PERMISSIONS). `at` is the server's clock. */
export const AiPrefs = z.object({
  permission: enumLeaf(AI_PERMISSIONS, AI_DEFAULTS.permission),
  version: leaf(z.number().int().min(0).max(1_000), AI_DEFAULTS.version),
  at: leaf(IsoDateTime.nullable(), AI_DEFAULTS.at),
});
export type AiPrefs = z.infer<typeof AiPrefs>;

// A missing section parses to its defaults; a non-object section falls back to them.
export const PreferencesV1 = z.object({
  v: z.literal(1).default(1),
  board: BoardPrefs.prefault({}).catch(() => BoardPrefs.parse({})),
  pieces: PiecesPrefs.prefault({}).catch(() => PiecesPrefs.parse({})),
  sound: SoundPrefs.prefault({}).catch(() => SoundPrefs.parse({})),
  appearance: AppearancePrefs.prefault({}).catch(() => AppearancePrefs.parse({})),
  notifications: NotificationPrefs.prefault({}).catch(() => NotificationPrefs.parse({})),
  ai: AiPrefs.prefault({}).catch(() => AiPrefs.parse({})),
  play: PlayPrefs.default({}),
});
export type PreferencesV1 = z.infer<typeof PreferencesV1>;

/**
 * A `play` leaf in a patch: a value sets it, `null` resets it to the hub default (the stored leaf is removed),
 * absent leaves it alone.
 */
export const PlayPrefsPatch = z.object({
  lastTab: PlayTab.nullable().optional(),
  tc: TcPreset.nullable().optional(),
  botStrength: BotStrength.nullable().optional(),
  friendStart: z.enum(["start", "legend"]).nullable().optional(),
  friendRated: z.boolean().nullable().optional(),
  onlinePosition: z.enum(["legend", "start"]).nullable().optional(),
  colorBot: ColorChoice.nullable().optional(),
  colorOnline: ColorChoice.nullable().optional(),
});
export type PlayPrefsPatch = z.infer<typeof PlayPrefsPatch>;

// P10's patch sections: a deep partial (a value sets the leaf; absent leaves it alone; no `null` resets, every P10 leaf
// has a default). Type errors are refused (400 `validation_failed`), unknown keys stripped.
export const BoardPrefsPatch = z.object({
  theme: z.enum(BOARD_THEMES).optional(),
  coords: z.enum(BOARD_COORDS).optional(),
  lastMove: z.boolean().optional(),
  legalMoves: z.boolean().optional(),
  orientation: z.enum(BOARD_ORIENTATIONS).optional(),
  input: z.enum(BOARD_INPUTS).optional(),
  premove: z.enum(BOARD_PREMOVES).optional(),
  autoQueen: z.boolean().optional(),
  tapConfirm: z.boolean().optional(),
});
export const PiecesPrefsPatch = z.object({
  set: z.enum(PIECE_SETS).optional(),
  shadow: z.enum(PIECE_SHADOWS).optional(),
  size: z.enum(PIECE_SIZES).optional(),
  animation: z.enum(PIECE_ANIMATIONS).optional(),
  materialDiff: z.boolean().optional(),
});
export const SoundPrefsPatch = z.object({
  volume: Volume.optional(),
  board: z.boolean().optional(),
  lowTimeTick: z.boolean().optional(),
  coachVoice: z.boolean().optional(),
  voiceRate: z.enum(VOICE_RATES).optional(),
  haptics: z.boolean().optional(),
});
export const AppearancePrefsPatch = z.object({
  theme: z.enum(APPEARANCE_THEMES).optional(),
  dimBoardInDark: z.boolean().optional(),
  motion: z.enum(MOTION_MODES).optional(),
  language: z.enum(LANGUAGES).optional(),
  singleKeyShortcuts: z.boolean().optional(),
});
const ChannelPatch = z.object({ push: z.boolean().optional(), email: z.boolean().optional() });
export const NotificationPrefsPatch = z.object({
  channels: z
    .object(Object.fromEntries(CHANNEL_KEYS.map((k) => [k, ChannelPatch.optional()])) as Record<ChannelKey, z.ZodOptional<typeof ChannelPatch>>)
    .optional(),
  reminderTime: ReminderTime.optional(),
  quietHours: z.object({ enabled: z.boolean().optional() }).optional(),
});

/** An answer: both leaves together, and only a version this server knows. The server adds `at`. */
export const AiPrefsPatch = z.object({
  permission: z.enum(["allowed", "declined"]),
  version: z.number().int().min(1).max(AI_PERMISSION_VERSION),
});
export type AiPrefsPatch = z.infer<typeof AiPrefsPatch>;

/**
 * Deep partial of every section (P10 widened P9's `{ play }`). Unknown sections and keys are stripped (not refused).
 * `play` is P9's patch exactly (its `null` resets).
 */
export const PreferencesV1Patch = z.object({
  board: BoardPrefsPatch.optional(),
  pieces: PiecesPrefsPatch.optional(),
  sound: SoundPrefsPatch.optional(),
  appearance: AppearancePrefsPatch.optional(),
  notifications: NotificationPrefsPatch.optional(),
  ai: AiPrefsPatch.optional(),
  play: PlayPrefsPatch.optional(),
});
export type PreferencesV1Patch = z.infer<typeof PreferencesV1Patch>;

// ── ME-3a `GET /api/me/preferences` → PrefsData (ETag = version); ME-3b `PATCH` PrefsPatchBody → PrefsData ──────────
/** `version` = `user_settings."prefsVersion"` (0 and `updatedAt: null` when the member has no row yet). */
export const PrefsData = z.object({
  prefs: PreferencesV1,
  version: z.number().int().min(0),
  updatedAt: IsoDateTime.nullable(),
});
export type PrefsData = z.infer<typeof PrefsData>;

/** Last write wins per leaf; `baseVersion` is informational (never a 412). */
export const PrefsPatchBody = z.object({ patch: PreferencesV1Patch, baseVersion: z.number().int().min(0) });
export type PrefsPatchBody = z.infer<typeof PrefsPatchBody>;
export type PrefsPatchInput = z.input<typeof PrefsPatchBody>;

// Limits and channel names (zod-free, so client code can import them): ./play-paths.ts.
export {
  PREFS_BROADCAST_CHANNEL,
  PREFS_MAX_BYTES,
  PREFS_PATCH_DEBOUNCE_MS,
  PREFS_STALE_MS,
  PREFS_WRITE_LIMIT,
} from "./play-paths";
