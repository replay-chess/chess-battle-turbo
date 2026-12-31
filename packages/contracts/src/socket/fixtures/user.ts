// Typed P4, P5 and P6 user-room payloads (phase-04 plan §7.6, phase-05 plan §7.4, phase-06 plan §7.3) for the UI packages (the demo routes simulate the socket with them),
// the worker and web tests, and the size tests. `worst` fills every field to its longest realistic value (25-char
// refs, 7-digit counters, the longest provider and error code, ISO instants, a full entitlement DTO with a payment
// issue and a scheduled period end), which is what USER_EVENT_BUDGETS are asserted against.
import { clipDisplayName, type UserEventName, type UserEventPayload } from "../user";

export const USER_FIXTURE_RUN_REF = "cm3p4r8un0001slzpimp4rtq1";
export const USER_FIXTURE_GAME_REF = "cm3p4g4me0003slzpfirst0g1";
/** A weakness snapshot key: `{weekStart}.{computedAt epoch ms in base36}` (2026-11-16, computed 2026-11-17 09:30Z). */
export const USER_FIXTURE_SNAPSHOT_KEY = `2026-11-16.${Date.parse("2026-11-17T09:30:00.000Z").toString(36)}`;
/** P9: a challenge code and the game its accept created. */
export const USER_FIXTURE_CHALLENGE_CODE = "8KQ2XM7P";
export const USER_FIXTURE_CHALLENGE_GAME_REF = "cm3p9chl0004slzpfriend7g2";
/** A 40-character display name (the token's DISPLAY_NAME_MAX), clipped to the event's 32 bytes. */
export const USER_FIXTURE_LONG_NAME = "Alexandra Konstantinova-Petrovskaya, Jr.";
/** P10: a data export job and the board's username (`knightowl_88`); a 20-character username for the worst case. */
export const USER_FIXTURE_EXPORT_REF = "cm3p10xp0rt0005slzpdata7z1";
export const USER_FIXTURE_USERNAME = "knightowl_88";
export const USER_FIXTURE_LONG_USERNAME = "a_twenty_char_handle";

/** Typical payloads, as the Done screen sees an import of the design's 480 games. */
export function userEventFixtures(): { [N in UserEventName]: UserEventPayload<N> } {
  return {
    "import:progress": {
      v: 1,
      runRef: USER_FIXTURE_RUN_REF,
      provider: "chesscom",
      phase: "saving",
      seen: 480,
      imported: 212,
      total: 480,
      analysed: 3,
    },
    "import:finished": {
      v: 1,
      runRef: USER_FIXTURE_RUN_REF,
      provider: "chesscom",
      imported: 474,
      skipped: 6,
      total: 480,
      newGames: 474,
      analysisQueued: 20,
      analysed: 5,
      firstReviewGameRef: USER_FIXTURE_GAME_REF,
    },
    "import:failed": {
      v: 1,
      runRef: USER_FIXTURE_RUN_REF,
      provider: "chesscom",
      code: "rate_limited",
      retryAt: "2026-11-10T09:31:00.000Z",
      imported: 212,
      total: 480,
    },
    "entitlement:changed": {
      v: 1,
      entitlement: {
        state: "trial",
        member: true,
        entitled: true,
        paywall: true,
        planKey: "monthly",
        interval: "month",
        priceCents: 499,
        status: "active",
        currentPeriodEnd: "2026-11-17T09:30:00.000Z",
        cancelAtPeriodEnd: false,
        trial: { active: true, used: true, endsAt: "2026-11-17T09:30:00.000Z", daysLeft: 7, eligible: false },
        paymentIssue: null,
        hasBillingPortal: true,
      },
      subscriptionUpdatedAt: "2026-11-10T09:30:00.000Z",
    },
    // P5 (phase-05 §7.4): after grading on another device, 4 due of 23; the next batch tomorrow at 08:00 UTC.
    "bank:due_changed": { v: 1, bankDue: 4, dueRaw: 6, total: 23, nextAt: "2026-11-11T08:00:00.000Z" },
    // P5: a backfill minute that extracted 3 games and added 5 cards.
    "mistakes:added": { v: 1, games: 3, added: 7, cardsAdded: 5, total: 28, bankDue: 9 },
    // P6 (phase-06 §7.3): the first build of a member with 212 imported games, 9 of 20 graded; then the READY write.
    "weakness:progress": { v: 1, pct: 47, step: "grade", etaSec: 495, stalled: false, analysed: 9, target: 100, importDone: 212, importTotal: 212 },
    "weakness:ready": { v: 1, snapshotKey: USER_FIXTURE_SNAPSHOT_KEY, status: "ready", version: 3, bumped: true, topLabel: "Missed forks" },
    // P7 (phase-07 §7.9): the verified LLM text of White's review is written (prompt v1).
    "review:text_ready": { v: 1, gameRef: USER_FIXTURE_GAME_REF, color: "w", status: "ready", promptVersion: 1 },
    // P9 (phase-09 §7.3): Martin accepted the design's link; someone declined it; a hub change on the phone.
    "challenge:accepted": {
      v: 1,
      code: USER_FIXTURE_CHALLENGE_CODE,
      gameRef: USER_FIXTURE_CHALLENGE_GAME_REF,
      by: { displayName: "martin_k" },
    },
    "challenge:declined": { v: 1, code: USER_FIXTURE_CHALLENGE_CODE, by: { displayName: "Priya Raman" } },
    // fix-r7: after their finished game, Martin challenges again (3+2).
    "challenge:invited": { v: 1, code: USER_FIXTURE_CHALLENGE_CODE, from: { displayName: "martin_k" }, tc: "3+2" },
    "prefs:updated": { v: 1, version: 13 },
    // P10 (phase-10 §5.4): a profile edit on another device, a block from the profile menu, the export the worker
    // built, and the first milestone of a new member.
    "profile:updated": { v: 1, fields: ["displayName", "avatar"] },
    "blocks:changed": { v: 1, username: USER_FIXTURE_USERNAME, blocked: true },
    "export:ready": { v: 1, jobRef: USER_FIXTURE_EXPORT_REF, expiresAt: "2026-11-24T09:30:00.000Z" },
    "milestone:awarded": { v: 1, kind: "GAMES_PLAYED", key: "10", title: "10 games played", detail: "Your first ten games on ReplayChess." },
  };
}

/** The longest payloads each event can carry. */
export function worstUserEventFixtures(): { [N in UserEventName]: UserEventPayload<N> } {
  const big = 9_999_999;
  return {
    "import:progress": {
      v: 1,
      runRef: USER_FIXTURE_RUN_REF,
      provider: "chesscom",
      phase: "reading",
      seen: big,
      imported: big,
      total: big,
      analysed: big,
    },
    "import:finished": {
      v: 1,
      runRef: USER_FIXTURE_RUN_REF,
      provider: "chesscom",
      imported: big,
      skipped: big,
      total: big,
      newGames: big,
      analysisQueued: big,
      analysed: big,
      firstReviewGameRef: USER_FIXTURE_GAME_REF,
    },
    "import:failed": {
      v: 1,
      runRef: USER_FIXTURE_RUN_REF,
      provider: "chesscom",
      code: "rate_limited",
      retryAt: "2026-11-10T09:31:00.000Z",
      imported: big,
      total: big,
    },
    "entitlement:changed": {
      v: 1,
      entitlement: {
        state: "cancelling",
        member: true,
        entitled: true,
        paywall: true,
        planKey: "monthly",
        interval: "month",
        priceCents: 99_999,
        status: "past_due",
        currentPeriodEnd: "2026-12-17T09:30:00.000Z",
        cancelAtPeriodEnd: true,
        trial: { active: false, used: true, endsAt: "2026-11-17T09:30:00.000Z", daysLeft: null, eligible: false },
        paymentIssue: { state: "last_day", accessEndsAt: "2026-12-17T09:30:00.000Z", accessEndsAtLabel: "Dec 17" },
        hasBillingPortal: true,
      },
      subscriptionUpdatedAt: "2026-12-10T09:30:00.000Z",
      paymentFailed: true,
      // P10: the longest cause.
      cause: "scheduled_change",
    },
    "bank:due_changed": { v: 1, bankDue: 99_999, dueRaw: 99_999, total: 99_999, nextAt: "2026-12-31T08:00:00.000Z" },
    "mistakes:added": { v: 1, games: 99_999, added: 99_999, cardsAdded: 99_999, total: 99_999, bankDue: 99_999 },
    // P6: 6-digit counters (an import of up to 999 999 games), a full-day ETA, the longest step name.
    "weakness:progress": {
      v: 1,
      pct: 100,
      step: "patterns",
      etaSec: 86_400,
      stalled: false,
      analysed: 999_999,
      target: 300,
      importDone: 999_999,
      importTotal: 999_999,
    },
    // P6: the longest status, a 7-digit version and a label at the schema's 40-character limit (the taxonomy's
    // weakness labels are shorter; an INSUFFICIENT write carries no label in practice).
    "weakness:ready": {
      v: 1,
      snapshotKey: USER_FIXTURE_SNAPSHOT_KEY,
      status: "insufficient",
      version: 9_999_999,
      bumped: false,
      topLabel: "Missed attacks on an exposed king, again",
    },
    // P7: the longest status and the highest prompt version a payload may carry.
    "review:text_ready": { v: 1, gameRef: USER_FIXTURE_GAME_REF, color: "b", status: "fallback", promptVersion: 9_999 },
    "challenge:accepted": {
      v: 1,
      code: USER_FIXTURE_CHALLENGE_CODE,
      gameRef: USER_FIXTURE_CHALLENGE_GAME_REF,
      by: { displayName: clipDisplayName(USER_FIXTURE_LONG_NAME) },
    },
    "challenge:declined": { v: 1, code: USER_FIXTURE_CHALLENGE_CODE, by: { displayName: clipDisplayName(USER_FIXTURE_LONG_NAME) } },
    "challenge:invited": { v: 1, code: USER_FIXTURE_CHALLENGE_CODE, from: { displayName: clipDisplayName(USER_FIXTURE_LONG_NAME) }, tc: "15+10" },
    "prefs:updated": { v: 1, version: 2_147_483_647 },
    // P10: every profile field; a 20-character username; a milestone at the schema limits (80 / 120 characters).
    "profile:updated": { v: 1, fields: ["displayName", "avatar", "bio", "country", "visibility", "username", "timeZone"] },
    "blocks:changed": { v: 1, username: USER_FIXTURE_LONG_USERNAME, blocked: false },
    "export:ready": { v: 1, jobRef: USER_FIXTURE_EXPORT_REF, expiresAt: "2026-12-31T23:59:59.999Z" },
    "milestone:awarded": {
      v: 1,
      kind: "x".repeat(40),
      key: "k".repeat(80),
      title: "T".repeat(80),
      detail: "D".repeat(120),
    },
  };
}
