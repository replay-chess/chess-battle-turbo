// Phase 10 HTTP contracts (phase-10 plan §7.2, §5.6, §8.6, §8.16; api-perf AP-12): the schemas accept the plan's
// realistic bodies and refuse the documented bad ones, the zod-free halves import nothing and agree with the schemas,
// and the additive edits to P1-P9 contracts (codes, me, games, reports, train, preferences, billing) keep the earlier
// phases' shapes. Fixtures here are plain values from the design boards (knightowl_88, Blitz 1184); every
// user-visible state is also reached from Postgres rows in the packages that build the routes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { DeleteAccountBody, DeletionPreview, ExportStatusDTO, PURGE_STEPS, UsernameAvailabilityQuery, UsernameBody } from "./account";
import * as billing from "./billing";
import * as billingPlain from "./billing.plain";
import { GamesQuery } from "./games";
import { MembershipState } from "./me";
import * as notifications from "./notifications";
import * as notificationsPlain from "./notifications.plain";
import { PlayerGamesQuery, PlayerPublic, PlayerSearchQuery, PlayerStatsDTO, PlayerViewer, RatingHistory, playerCacheTag } from "./players";
import { AiPrefsPatch, PreferencesV1, PreferencesV1Patch, PrefsPatchBody } from "./preferences";
import * as prefsPlain from "./preferences.plain";
import { AvatarUploadBody, BlockListItem, ExportPgnQuery, ReviewBatchBody, UpdateProfileBody, exportPgnFilename } from "./profile";
import * as rules from "./profile.rules";
import { ContentReportBody, ReportBody, isContentReport } from "./reports";
import { TrainPrefsPatch } from "./train";

/** The web's list (contracts cannot import apps/web): read from its source, in order. */
function webCancellationFeedback(): string[] {
  const source = readFileSync(new URL("../../../../apps/web/lib/billing/subscription-action-rules.ts", import.meta.url), "utf8");
  const body = /CANCELLATION_FEEDBACK_VALUES = \[([^\]]*)\]/.exec(source)?.[1] ?? "";
  return Array.from(body.matchAll(/"([a-z_]+)"/g), (m) => m[1] as string);
}

const REF = "cm3p10usr0001slzpknight88";
const GAME = "cm3p10gme0002slzpopera001";

const zodFree = (file: string) => {
  const source = readFileSync(new URL(file, import.meta.url), "utf8");
  assert.doesNotMatch(source, /^\s*import\s/m, `${file} imports nothing`);
  assert.doesNotMatch(source, /\brequire\(|\bimport\(/, file);
  assert.doesNotMatch(source, /^\s*export\s[^;]*\sfrom\s/m, file);
};

describe("P10 zod-free modules", () => {
  it("profile.rules, billing.plain, notifications.plain and preferences.plain import nothing", () => {
    for (const file of ["./profile.rules.ts", "./billing.plain.ts", "./notifications.plain.ts", "./preferences.plain.ts"]) zodFree(file);
  });

  it("the schema modules re-export the same values", () => {
    assert.equal(billing.MEMBERSHIP_VIEW_STATES, billingPlain.MEMBERSHIP_VIEW_STATES);
    assert.equal(notifications.CHANNEL_KEYS, notificationsPlain.CHANNEL_KEYS);
    assert.deepEqual(billing.MembershipViewState.options, [...billingPlain.MEMBERSHIP_VIEW_STATES]);
    assert.deepEqual(notifications.NotificationKind.options, [...notificationsPlain.NOTIFICATION_KINDS]);
  });

  it("prefsSectionDefaults() is exactly what PreferencesV1 parses {} to (minus play)", () => {
    const { v, play, ...sections } = PreferencesV1.parse({});
    assert.equal(v, 1);
    assert.deepEqual(play, {});
    assert.deepEqual(sections, prefsPlain.prefsSectionDefaults());
    for (const key of notificationsPlain.CHANNEL_KEYS) {
      assert.deepEqual(sections.notifications.channels[key], notificationsPlain.CHANNEL_DEFAULTS[key], key);
    }
  });
});

describe("profile.rules (§8.6, §8.16)", () => {
  it("usernames: 3–20, a letter or digit first, then letters, digits or _; case-insensitive key", () => {
    for (const ok of ["knightowl_88", "abc", "A1_", "x".repeat(20), "9lives"]) assert.equal(rules.checkUsernameFormat(ok), null, ok);
    assert.equal(rules.checkUsernameFormat("ab"), rules.MSG.usernameShort);
    assert.equal(rules.checkUsernameFormat("x".repeat(21)), rules.MSG.usernameLong);
    for (const bad of ["_abc", "ab-c", "ab c", "émile"]) assert.equal(rules.checkUsernameFormat(bad), rules.MSG.usernameChars, bad);
    assert.equal(rules.usernameKeyOf("KnightOwl_88"), "knightowl_88");
    assert.equal(rules.normaliseUsernameInput("  @KnightOwl_88 "), "KnightOwl_88");
    assert.ok(rules.USERNAME_KEY_RE.test("knightowl_88"));
  });

  it("display names: NFC, whitespace collapsed, 3–24 of letters, digits, spaces, dots and dashes", () => {
    assert.equal(rules.normaliseDisplayName("  Priya   Raman "), "Priya Raman");
    assert.equal(rules.checkDisplayName("José Raúl Capablanca"), null);
    assert.equal(rules.checkDisplayName("Ma"), rules.MSG.nameShort);
    assert.equal(rules.checkDisplayName("x".repeat(25)), rules.MSG.nameLong);
    assert.equal(rules.checkDisplayName("knight<owl>"), rules.MSG.nameChars);
    assert.equal(rules.checkDisplayName("Анна-Мария St."), null, "Unicode letters, a dash and a dot");
  });

  it("bios: ≤ 160 after collapsing newlines, no links", () => {
    assert.equal(rules.checkBio("Club player from Pune.\nLove the Najdorf."), null);
    assert.equal(rules.normaliseBio("a\n\nb"), "a b");
    assert.equal(rules.checkBio("x".repeat(161)), rules.MSG.bioLong);
    for (const link of ["see https://x.io", "www.example.org", "mail me a@b.co", "my site chess.com/member/x", "join lichess.org"]) {
      assert.equal(rules.checkBio(link), rules.MSG.bioLink, link);
    }
    assert.equal(rules.checkBio("e4 e5. Nf3 is my move; I play 1.d4 too"), null, "chess notation is not a link");
  });

  it("avatars and initials", () => {
    assert.equal(rules.checkAvatarFile("image/webp", 30_000), null);
    assert.equal(rules.checkAvatarFile("image/heic", 30_000), "type");
    assert.equal(rules.checkAvatarFile("image/png", rules.AVATAR_MAX_BYTES + 1), "too_large");
    assert.equal(rules.avatarTooLargeMessage(4.2 * 1_048_576), "That file is 4.2 MB. Use a PNG or JPG under 2 MB.");
    assert.equal(rules.initialsOf("Priya Raman"), "PR");
    assert.equal(rules.initialsOf(null, "knightowl_88"), "K8", "a username splits on _ like a space");
    assert.equal(rules.initialsOf("émile"), "É");
    assert.ok(rules.AVATAR_KEY_RE.test(`avatars/${REF}/0b6f2c1e-6a4e-4c4b-9d0a-1f2e3d4c5b6a.webp`));
    assert.equal(rules.AVATAR_KEY_RE.test(`avatars/${REF}/../../x.webp`), false);
  });
});

describe("profile.ts (ME-6b, ME-8, P10-1, P10-2)", () => {
  it("UpdateProfileBody normalises, validates with the rule messages, and refuses an empty patch", () => {
    const body = UpdateProfileBody.parse({ displayName: "  Priya   Raman ", bio: "Najdorf\nfan", countryCode: "IN", visibility: "private" });
    assert.deepEqual(body, { displayName: "Priya Raman", bio: "Najdorf fan", countryCode: "IN", visibility: "private" });
    const bad = UpdateProfileBody.safeParse({ displayName: "Ma", bio: "www.spam.com" });
    assert.equal(bad.success, false);
    const messages = bad.error!.issues.map((i) => i.message);
    assert.ok(messages.includes(rules.MSG.nameShort) && messages.includes(rules.MSG.bioLink), messages.join(" | "));
    assert.equal(UpdateProfileBody.safeParse({}).success, false);
    assert.equal(UpdateProfileBody.safeParse({ countryCode: "in" }).success, false);
    assert.equal(UpdateProfileBody.safeParse({ avatar: { kind: "initials" } }).success, true);
    assert.equal(UpdateProfileBody.safeParse({ avatar: { kind: "upload", key: "avatars/other/x.webp" } }).success, false);
    assert.equal(UpdateProfileBody.safeParse({ bio: null }).success, true, "null clears the bio");
    assert.equal(UpdateProfileBody.safeParse({ displayName: "Priya", extra: 1 }).success, false, "strict");
  });

  it("AvatarUploadBody: the three types, ≤ 2 MiB", () => {
    assert.equal(AvatarUploadBody.safeParse({ contentType: "image/webp", bytes: 28_400 }).success, true);
    assert.equal(AvatarUploadBody.safeParse({ contentType: "image/gif", bytes: 28_400 }).success, false);
    assert.equal(AvatarUploadBody.safeParse({ contentType: "image/png", bytes: 2_097_153 }).success, false);
  });

  it("ReviewBatchBody 1..50 refs; ExportPgnQuery refs≤500 xor all=1; the download name", () => {
    assert.equal(ReviewBatchBody.safeParse({ refs: [GAME] }).success, true);
    assert.equal(ReviewBatchBody.safeParse({ refs: [] }).success, false);
    assert.equal(ReviewBatchBody.safeParse({ refs: Array(51).fill(GAME) }).success, false);
    assert.deepEqual(ExportPgnQuery.parse({ refs: `${GAME},${REF}` }), { refs: [GAME, REF] });
    assert.deepEqual(ExportPgnQuery.parse({ all: "1" }), { all: "1" });
    assert.equal(ExportPgnQuery.safeParse({}).success, false);
    assert.equal(ExportPgnQuery.safeParse({ refs: GAME, all: "1" }).success, false);
    assert.equal(ExportPgnQuery.safeParse({ refs: Array(501).fill(GAME).join(",") }).success, false);
    assert.equal(exportPgnFilename("knightowl_88", new Date("2026-11-03T22:10:00Z")), "replaychess-knightowl_88-2026-11-03.pgn");
  });
});

describe("players.ts (PLY-1…8)", () => {
  const history = {
    pool: "blitz",
    points: [[1_759_000_000, 1146], [1_761_000_000, 1231], [1_762_000_000, 1184]],
    first: 1146,
    last: 1184,
    peak: 1231,
    peakAt: "2026-10-20T18:00:00.000Z",
    delta: 38,
    aria: "blitz rating over 90 days, from 1146 to 1184, peak 1231",
  } as const;
  const card = { username: "knightowl_88", displayName: "Priya Raman", initials: "PR", avatarUrl: null, headline: { label: "Blitz", rating: 1184 } };

  it("PlayerPublic: full and limited projections; never viewer fields", () => {
    const full = {
      player: {
        ...card,
        bio: "Najdorf fan.",
        countryCode: "IN",
        joinedAt: "2026-03-01T10:00:00.000Z",
        visibility: "public",
        ratings: { blitz: { rating: 1184, peak: 1231, games: 412, provisional: false } },
        gamesTotal: 412,
        linked: [{ provider: "chesscom", username: "KnightOwl88", rating: 1290 }],
        ref: REF,
      },
      access: "full",
      overview: {
        defaultPool: "blitz",
        ratingHistory: history,
        recentGames: [],
        strengths: null,
        strengthsProgress: { analysed: 9, needed: 20 },
        milestones: [],
      },
      states: { newUser: false, notLinked: false },
    };
    assert.equal(PlayerPublic.safeParse(full).success, true);
    const limited = { ...full, player: { ...full.player, bio: null, gamesTotal: null, visibility: "private" }, access: "limited", overview: null };
    assert.equal(PlayerPublic.safeParse(limited).success, true);
    assert.equal(PlayerPublic.safeParse({ ...full, relation: "self" }).success, false, "strict: no viewer field can leak in");
    assert.equal(PlayerPublic.safeParse({ ...full, player: { ...full.player, email: "x@y.z" } }).success, false);
  });

  it("PlayerViewer and RatingHistory", () => {
    assert.equal(
      PlayerViewer.safeParse({ relation: "member", access: "full", canChallenge: true, blocked: false, presenceTicket: "t.s", h2h: { w: 3, d: 1, l: 2, recent: [], last: null } }).success,
      true,
    );
    assert.equal(PlayerViewer.safeParse({ relation: "guest", access: "full", canChallenge: false, blocked: false, presenceTicket: null, h2h: null }).success, false);
    assert.equal(RatingHistory.safeParse(history).success, true);
    assert.equal(RatingHistory.safeParse({ ...history, points: Array(61).fill([1, 1]) }).success, false, "≤ 60 points");
  });

  it("queries: games ≤ 30 (0 = counts only), search 2–40 chars ≤ 8", () => {
    assert.deepEqual(PlayerGamesQuery.parse({ result: "win", legend: "1", limit: "0" }), { result: "win", legend: true, limit: 0 });
    assert.equal(PlayerGamesQuery.parse({}).limit, 30);
    assert.equal(PlayerGamesQuery.safeParse({ limit: "31" }).success, false);
    assert.equal(PlayerGamesQuery.safeParse({ src: "replay,chesscom" }).success, true);
    assert.equal(PlayerGamesQuery.safeParse({ src: "replay,fide" }).success, false);
    assert.equal(PlayerSearchQuery.safeParse({ q: "k" }).success, false);
    assert.equal(PlayerSearchQuery.safeParse({ q: "kn", limit: "9" }).success, false);
    assert.equal(playerCacheTag("knightowl_88"), "player:knightowl_88");
  });

  it("PlayerStatsDTO accepts the not-enough state", () => {
    const empty = { you: null, band: null, analysed: 0 };
    assert.equal(
      PlayerStatsDTO.safeParse({
        pool: "rapid",
        window: "90d",
        games: 2,
        wins: 1,
        draws: 0,
        losses: 1,
        statLine: null,
        phases: { opening: empty, middlegame: empty, endgame: empty },
        band: null,
        pendingAnalysis: 1,
        highlights: { highest: null, bestWin: null, bestStreak: null, avgOpponent: null },
        byColour: { whiteScorePct: null, blackScorePct: null },
        enough: false,
      }).success,
      true,
    );
  });
});

describe("account.ts, notifications.ts", () => {
  it("usernames, export status, deletion", () => {
    assert.deepEqual(UsernameAvailabilityQuery.parse({ u: " @KnightOwl_88" }), { u: "KnightOwl_88" });
    assert.deepEqual(UsernameBody.parse({ username: "@knightowl_89" }), { username: "knightowl_89" });
    assert.equal(UsernameBody.safeParse({ username: "_bad" }).success, false);
    assert.equal(
      ExportStatusDTO.safeParse({ ref: null, status: "none", requestedAt: null, readyAt: null, expiresAt: null, nextAllowedAt: null }).success,
      true,
    );
    assert.equal(
      DeletionPreview.safeParse({
        username: "knightowl_88",
        emailMasked: "p•••@gmail.com",
        counts: { games: 412, mistakes: 41, linkedAccounts: 1 },
        membership: { active: true, inTrial: false, periodEnd: "2026-11-12T00:00:00.000Z", managedBy: "web" },
        blockers: ["in_game"],
      }).success,
      true,
    );
    assert.equal(DeleteAccountBody.safeParse({ confirm: "knightowl_88" }).success, true);
    assert.deepEqual([...PURGE_STEPS], ["billing_cancel", "billing_customer_delete", "clerk_delete", "lichess_revoke", "r2_delete", "posthog_delete", "confirmation_email"]);
  });

  it("push subscription bodies: https only, strict, platform list", () => {
    const body = {
      endpoint: "https://fcm.googleapis.com/fcm/send/abc123",
      keys: { p256dh: "B".repeat(87), auth: "a".repeat(22) },
      platform: "android",
    };
    assert.equal(notifications.PushSubscriptionBody.safeParse(body).success, true);
    assert.equal(notifications.PushSubscriptionBody.safeParse({ ...body, endpoint: "http://x.test/p" }).success, false);
    assert.equal(notifications.PushSubscriptionBody.safeParse({ ...body, platform: "ios" }).success, false);
    assert.equal(notifications.UnsubscribeQuery.safeParse({ t: "abc.def" }).success, false, "too short to be a token");
    assert.equal(notifications.UnsubscribeQuery.safeParse({ t: "eyJ1IjoiY20zcDEwIn0.c2lnbmF0dXJl" }).success, true);
    assert.equal(notifications.PushPayload.safeParse({ v: 1, id: REF, kind: "TEST", title: "ReplayChess", body: "Test", url: "//evil.test", sig: "s" }).success, false);
  });
});

describe("the native apps' additions (docs/native)", () => {
  const DEVICE = "7D3F1C52-2D0B-4A1E-9C39-1F0E8B7A6C5D";
  it("push devices: one body per transport, the token's shape, a UUID install id in lower case", () => {
    const { PushDeviceBody, PushDeviceDeleteQuery } = notifications;
    const apns = { transport: "apns", token: "ab".repeat(32), apnsEnv: "sandbox", appId: "tech.playchess.app", deviceId: DEVICE, appVersion: "1.0.0" };
    const fcm = { transport: "fcm", token: `${"d".repeat(22)}:${"A_-9".repeat(33)}`, appId: "tech.playchess.app", deviceId: DEVICE, appVersion: "1.0.0" };
    assert.equal(PushDeviceBody.parse(apns).deviceId, DEVICE.toLowerCase());
    assert.equal(PushDeviceBody.safeParse(fcm).success, true);
    for (const bad of [
      { ...apns, token: "AB".repeat(32) },
      { ...apns, token: "ab".repeat(20) },
      { ...apns, apnsEnv: undefined },
      { ...apns, transport: "web" },
      { ...apns, userId: "1" },
      { ...fcm, apnsEnv: "production" },
      { ...fcm, token: "short" },
      { ...fcm, deviceId: "phone" },
      { ...fcm, appId: "x y" },
    ]) {
      assert.equal(PushDeviceBody.safeParse(bad).success, false, JSON.stringify(bad));
    }
    assert.deepEqual(PushDeviceDeleteQuery.parse({ deviceId: DEVICE }), { deviceId: DEVICE.toLowerCase() });
    assert.equal(PushDeviceDeleteQuery.safeParse({}).success, false);
  });

  it("haptics and the AI permission: defaults, the patch, and who is allowed", () => {
    const d = PreferencesV1.parse({});
    assert.equal(d.sound.haptics, true);
    assert.deepEqual(d.ai, { permission: "unset", version: 0, at: null });
    assert.deepEqual(PreferencesV1.parse({ ai: "junk" }).ai, d.ai, "a malformed section reads as unanswered");
    assert.equal(AiPrefsPatch.safeParse({ permission: "allowed", version: prefsPlain.AI_PERMISSION_VERSION }).success, true);
    for (const bad of [{ permission: "unset", version: 1 }, { permission: "allowed" }, { version: 1 }, { permission: "allowed", version: prefsPlain.AI_PERMISSION_VERSION + 1 }]) {
      assert.equal(AiPrefsPatch.safeParse(bad).success, false, JSON.stringify(bad));
    }
    assert.equal(prefsPlain.aiAllowed({ permission: "allowed", version: 1 }), true);
    assert.equal(prefsPlain.aiAllowed({ permission: "allowed", version: 0 }), false);
    assert.equal(prefsPlain.aiAllowed(null), false);
    // The review-text job sees no client: no answer is a yes for a website account, a no for one made in an app.
    assert.equal(prefsPlain.aiBackgroundAllowed(undefined, false), true);
    assert.equal(prefsPlain.aiBackgroundAllowed({ app: true }, false), false);
    assert.equal(prefsPlain.aiBackgroundAllowed({ app: true, permission: "allowed", version: 1 }, false), true);
    assert.equal(prefsPlain.aiBackgroundAllowed({ permission: "declined", version: 1 }, false), false);
    assert.equal(prefsPlain.aiBackgroundAllowed(undefined, prefsPlain.aiPermissionForEveryone({ COACH_AI_PERMISSION: " Everyone " })), false);
  });

  it("a blocked player in the list; a suspended or deleted one has no username", () => {
    const row = { username: "tal_fan_77", displayName: "Tal Fan", avatarUrl: null, initials: "TF", blockedAt: "2026-12-01T00:00:00.000Z" };
    assert.equal(BlockListItem.safeParse(row).success, true);
    assert.equal(BlockListItem.safeParse({ ...row, username: null }).success, true);
    assert.equal(BlockListItem.safeParse({ ...row, blockedAt: "yesterday" }).success, false);
  });
});

describe("additive edits to earlier phases' contracts", () => {
  it("MembershipState gained paused (P1's values first, unchanged)", () => {
    assert.deepEqual(MembershipState.options, ["member", "trial", "grace", "cancelling", "lapsed", "none", "paused"]);
  });

  it("GamesQuery gained src and legend; P3/P4 fields unchanged", () => {
    assert.deepEqual(GamesQuery.parse({ src: "replay,lichess", legend: "true", source: "replay" }), {
      src: "replay,lichess",
      legend: true,
      source: "replay",
      limit: 30,
    });
    assert.equal(GamesQuery.safeParse({ src: "fide" }).success, false);
  });

  it("ReportBody is a union: P5's branch unchanged, P10's user and game branches", () => {
    const p5 = { targetType: "puzzle", targetRef: "00sHx", reason: "wrong_solution", fen: "8/8/8/8/8/8/8/K6k w - - 0 1" } as const;
    assert.equal(ContentReportBody.safeParse(p5).success, true);
    assert.equal(ReportBody.safeParse(p5).success, true);
    assert.equal(isContentReport(ReportBody.parse(p5)), true);
    const user = ReportBody.parse({ targetType: "user", targetRef: REF, reason: "inappropriate_name", note: "slur" });
    assert.equal(isContentReport(user), false);
    assert.equal(ReportBody.safeParse({ targetType: "game", targetRef: GAME, reportedUserRef: REF, reason: "cheating" }).success, true);
    assert.equal(ReportBody.safeParse({ targetType: "game", targetRef: GAME, reason: "cheating" }).success, false, "a game report names the player");
    assert.equal(ReportBody.safeParse({ targetType: "user", targetRef: REF, reason: "wrong_solution" }).success, false);
    assert.equal(ReportBody.safeParse({ targetType: "user", targetRef: REF, reason: "abuse", fen: p5.fen }).success, false, "strict");
  });

  it("TrainPrefsPatch keeps P5's ranges; the Training screen offers a subset", () => {
    const o = prefsPlain.TRAIN_SETTINGS_OPTIONS;
    for (const cap of o.bankDailyCap) assert.equal(TrainPrefsPatch.safeParse({ bankDailyCap: cap }).success, true, `cap ${cap}`);
    for (const h of [o.releaseHour.min, o.releaseHour.max]) assert.equal(TrainPrefsPatch.safeParse({ releaseHour: h }).success, true);
    for (const h of [o.dayStartHour.min, o.dayStartHour.max]) assert.equal(TrainPrefsPatch.safeParse({ dayStartHour: h }).success, true);
    assert.equal(TrainPrefsPatch.safeParse({ newPerDay: o.newPerDay.max }).success, true);
  });

  it("PreferencesV1: P10 sections default, tolerate a bad leaf, strip unknown keys; play exactly as P9 wrote it", () => {
    const doc = PreferencesV1.parse({ board: { theme: "walnut", coords: 7, x: 1 }, notifications: { timezone: "Asia/Kolkata", reminderTime: "21:30" } });
    assert.equal(doc.board.theme, "walnut");
    assert.equal(doc.board.coords, "inside", "an invalid leaf falls back to its default");
    assert.equal("x" in doc.board, false);
    assert.equal("timezone" in doc.notifications, false, "users.timeZone is the only stored zone");
    assert.equal(doc.notifications.reminderTime, "21:30");
    assert.deepEqual(PreferencesV1.parse({ board: "garbage" }).board, prefsPlain.prefsSectionDefaults().board);
    assert.equal(PreferencesV1.safeParse({ play: { botStrength: 1000 } }).success, false, "P9's play leaves stay validated");
    assert.ok(Buffer.byteLength(JSON.stringify(PreferencesV1.parse({}))) <= 4_096, "the full default document fits PREFS_MAX_BYTES");
  });

  it("PreferencesV1Patch: a deep partial of every section; type errors refused; unknown keys stripped", () => {
    assert.deepEqual(
      PreferencesV1Patch.parse({ notifications: { channels: { mistakes_due: { email: true } }, quietHours: { enabled: false } }, sound: { volume: 40 } }),
      { notifications: { channels: { mistakes_due: { email: true } }, quietHours: { enabled: false } }, sound: { volume: 40 } },
    );
    assert.equal(PreferencesV1Patch.safeParse({ sound: { volume: 101 } }).success, false);
    assert.equal(PreferencesV1Patch.safeParse({ appearance: { theme: "sepia" } }).success, false);
    // The `debug-reminder` hook's free "HH:MM" passes the contract (ME-3b refuses it in production); a malformed time
    // never does.
    assert.equal(PreferencesV1Patch.safeParse({ notifications: { reminderTime: "07:00" } }).success, true);
    for (const bad of ["7:00", "24:00", "19:60", "noon", "19:00:00"]) {
      assert.equal(PreferencesV1Patch.safeParse({ notifications: { reminderTime: bad } }).success, false, bad);
    }
    assert.deepEqual(PreferencesV1Patch.parse({ training: { weakness: {} } }), {}, "no training section (P6 keeps its scope)");
    assert.equal(PrefsPatchBody.safeParse({ patch: { board: { theme: "sage" } }, baseVersion: 12 }).success, true);
  });
});

describe("billing.ts (§7.2, D13)", () => {
  const view = {
    state: "active",
    plan: { key: "monthly", name: "Coaching", priceCents: 499, currency: "USD", interval: "month" },
    periodEnd: "2026-11-12T00:00:00.000Z",
    cancelAtPeriodEnd: false,
    cancelledAt: null,
    trial: { active: false, used: true, startedAt: "2026-10-05T00:00:00.000Z", endsAt: "2026-10-12T00:00:00.000Z", day: null, daysLeft: 0 },
    scheduledChange: null,
    pause: null,
    payment: { lastFailedAt: null, reason: null, nextRetryAt: null },
    actions: {
      switchTo: ["yearly"],
      cancel: true,
      resume: false,
      keepYearly: false,
      pause: true,
      cancelPause: false,
      resumeNow: false,
      updatePayment: false,
      portal: true,
      renew: false,
      startTrial: false,
    },
    managedBy: "web",
    notes: [],
    summary: "Coaching · monthly",
    freshness: { source: "db", subscriptionUpdatedAt: "2026-10-12T00:00:01.000Z" },
  };

  it("MembershipView: 13 states, strict, every action key", () => {
    assert.equal(billing.MembershipView.safeParse(view).success, true);
    assert.equal(billingPlain.MEMBERSHIP_VIEW_STATES.length, 11, "11 server states + loading/error = the 13 of §8.1");
    assert.equal(billingPlain.MEMBERSHIP_VIEW_STATES.length + billingPlain.MEMBERSHIP_CLIENT_STATES.length, 13);
    assert.equal(billing.MembershipView.safeParse({ ...view, actions: { ...view.actions, refund: true } }).success, false);
    const { pause: _omit, ...withoutPause } = view.actions;
    assert.equal(billing.MembershipView.safeParse({ ...view, actions: withoutPause }).success, false);
    assert.equal(
      billing.MembershipView.safeParse({ ...view, state: "paused", pause: { phase: "active", from: "2026-11-12T00:00:00.000Z", until: "2026-12-12T00:00:00.000Z" } }).success,
      true,
    );
  });

  it("details, bodies and the refresh extension", () => {
    assert.equal(billing.BillingDetails.safeParse({ card: null, invoices: [], degraded: true }).success, true);
    assert.equal(
      billing.BillingDetails.safeParse({
        card: { network: "Visa", last4: "4242", expMonth: "08", expYear: "28", declined: false },
        invoices: [{ paymentId: "pay_8F2K", date: "2026-10-12T00:00:00.000Z", description: "Coaching · monthly", amountCents: 499, currency: "USD", status: "paid", invoiceUrl: null }],
        degraded: false,
      }).success,
      true,
    );
    assert.equal(billing.CancelBody.safeParse({ feedback: "too_expensive", offerShown: "both" }).success, true);
    assert.equal(billing.CancelBody.safeParse({ feedback: "too_expensive", offerShown: "both", comment: "x".repeat(1_001) }).success, false);
    assert.equal(billing.PauseBody.safeParse({ months: 1 }).success, true);
    assert.equal(billing.PauseBody.safeParse({ months: 2 }).success, false);
    assert.equal(billing.ChangePlanBody.safeParse({ plan: "legacy" }).success, false);
    assert.equal(billing.PortalBody.safeParse({ returnPath: "//evil.test" }).success, false);
    assert.equal(billing.BillingRefreshDataV10.safeParse({ entitlement: undefined }).success, false);
    assert.equal("membership" in billing.BillingRefreshDataV10.shape, true);
  });

  it("cancel feedback values equal the web's CANCELLATION_FEEDBACK_VALUES (same order)", () => {
    assert.deepEqual([...billingPlain.CANCEL_FEEDBACK_VALUES], webCancellationFeedback());
    assert.equal(webCancellationFeedback().length, 8);
  });

  it("nothing in the billing contracts names a payment provider", () => {
    // Provider names, spelled so that a repository-wide grep for them finds only the adapters.
    const PROVIDER = /\b(p[o]lar|d[o]d[o]|str[i]pe|p[a]ddle)\b/i;
    for (const file of ["./billing.plain.ts", "./billing.ts"]) {
      const source = readFileSync(new URL(file, import.meta.url), "utf8");
      assert.doesNotMatch(source, PROVIDER, file);
    }
    const p10Part = readFileSync(new URL("./billing.ts", import.meta.url), "utf8").split("// ── P10")[1] ?? "";
    assert.ok(p10Part.length > 0);
  });
});
