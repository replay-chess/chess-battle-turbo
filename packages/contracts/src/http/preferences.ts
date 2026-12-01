// Synced preferences (phase-09 plan §6.2, §7.1 ME-3a/b, §7.2; interface check §0.19). `PreferencesV1` lives here, not in
// PKG/db/src/json/preferences.ts as the plan sketched: `@repo/contracts` is the leaf package and cannot import
// `@repo/db`, so the DB layer and `@repo/domain` import these schemas from contracts.
//
// P9 owns the `play` section (the hub's remembered choices, R12: `botStrength` lives here, there is no `train`
// section). The other sections belong to P10 (phase-10 plan §7.2): P9 reads them permissively (unknown leaves kept,
// so a row P10 writes later still parses here) and never writes them, so `PreferencesV1Patch` carries `play` only and
// strips everything else (unknown keys are stripped, never refused: a client one release ahead keeps working).
import { z } from "zod";
import { IsoDateTime } from "./common";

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

/** A section another phase owns (P10): read permissively, unknown leaves kept, never written by P9. */
const ForeignSection = z.looseObject({});

export const PreferencesV1 = z.object({
  v: z.literal(1).default(1),
  board: ForeignSection.default({}),
  pieces: ForeignSection.default({}),
  sound: ForeignSection.default({}),
  appearance: ForeignSection.default({}),
  notifications: ForeignSection.default({}),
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

/** Deep partial of the sections P9 writes. Other sections and unknown keys are stripped (not refused). */
export const PreferencesV1Patch = z.object({ play: PlayPrefsPatch.optional() });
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
