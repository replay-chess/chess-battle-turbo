// Typed P9 queue payloads (phase-09 plan §7.3, §9.4) for the queue UI's demo states, the socket server's tests and the
// size tests. Realistic values: 25-character cuid refs, 13-digit epoch-ms times, a 176-character Clerk avatar URL (the
// length on the dev database, as test/fixtures.ts), and the longest legend position the dev database seeds (the
// Opera Game: its name, event, label and start FEN) with the kebab slug P8 gives it. `worst` fills every field to its
// longest realistic value and is what the two size-test exceptions are measured against.
import type { CommandOk } from "../commands";
import type { QueueEventName, QueueEventPayload } from "../queue";

export const QUEUE_T0 = 1_793_563_200_000;
export const QUEUE_GAME_REF = "cm3p9q7m10005slzponline5k";
export const QUEUE_OPPONENT_REF = "cm1a7s3c10003ls8dh2m7q5yt";
/** P8's slug for the Opera Game (61 characters); the position of the day of the fixtures. */
export const QUEUE_LEGEND_SLUG = "morphy-vs-duke-karl-of-brunswick-and-count-isouard-paris-1858";
export const QUEUE_OPERA_START_FEN = "rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R w KQkq - 0 10";
/** A 40-character display name (DISPLAY_NAME_MAX). */
export const QUEUE_LONG_NAME = "Alexandra Konstantinova-Petrovskaya, Jr.";
/** Clerk avatar URLs are 176 characters on the dev database. */
export const QUEUE_AVATAR_URL = `https://img.clerk.com/${"eyJ0eXBlIjoicHJveHkiLCJzcmMiOiJodHRwczovL2ltYWdlcy5jbGVyay5kZXYvb2F1dGhfZ29vZ2xlL2ltZ18yZjVu".padEnd(129, "Q")}${QUEUE_OPPONENT_REF}`;

/**
 * The bucket key of a blitz search (plan §8.2.2: `"{ns}{group}:std"` or `"{ns}{group}:legend:{slug}"`, `ns` = the
 * token's `e2eRun` prefix in APP_ENV=test only).
 */
export function queuePoolKey(options: { position?: "legend" | "start"; e2eRun?: string } = {}): string {
  const position = options.position ?? "legend";
  const key = position === "legend" ? `blitz:legend:${QUEUE_LEGEND_SLUG}` : "blitz:std";
  return options.e2eRun ? `${options.e2eRun}:${key}` : key;
}

/** The `queue:join` ack for a 5+3 search from the position of the day (a 1184 provisional member). */
export function queueJoinOkFixture(options: { position?: "legend" | "start"; e2eRun?: string } = {}): CommandOk<"queue:join"> {
  const legend = (options.position ?? "legend") === "legend";
  const joinedAt = QUEUE_T0 + 612_345;
  return {
    ok: true,
    poolKey: queuePoolKey(options),
    pool: "blitz",
    preset: "5+3",
    joinedAt,
    serverNow: joinedAt + 18,
    rating: { value: 1_184, provisional: true },
    range: { min: 1_084, max: 1_284, plusMinus: 100 },
    widenAt: joinedAt + 20_000,
    mergeAt: joinedAt + 40_000,
    timeoutAt: joinedAt + 120_000,
    studySeconds: legend ? 30 : 0,
    preview: legend
      ? {
          slug: QUEUE_LEGEND_SLUG,
          name: "Morphy vs Duke Karl of Brunswick and Count Isouard",
          event: "Paris Opera",
          year: 1858,
          sideToMove: "w",
          afterLabel: "After 9…b5",
          fen: QUEUE_OPERA_START_FEN,
        }
      : null,
  };
}

/** One payload per queue event; `worst` = a 40-character opponent name with a Clerk avatar URL. */
export function queueEventFixtures(options: { worst?: boolean } = {}): { [N in QueueEventName]: QueueEventPayload<N> } {
  const worst = options.worst ?? false;
  const startsAt = QUEUE_T0 + 641_002;
  return {
    "queue:status": { widened: true, range: { min: 984, max: 1_384, plusMinus: 200 }, merged: true, group: "blitz" },
    "queue:matched": {
      gameRef: QUEUE_GAME_REF,
      you: "b",
      opponent: {
        ref: QUEUE_OPPONENT_REF,
        displayName: worst ? QUEUE_LONG_NAME : "martin_k",
        initials: worst ? "AK" : "MK",
        avatarUrl: worst ? QUEUE_AVATAR_URL : null,
        rating: 1_207,
        provisional: false,
      },
      preset: worst ? "15+10" : "5+3",
      merged: worst,
      // The worst case is the casual pair-capped match (the optional `pairCap`).
      rated: !worst,
      ...(worst ? { pairCap: true as const } : {}),
      startsAt,
      serverNow: startsAt - 3_000,
    },
    "queue:timeout": { searchedMs: 60_012, poolKey: queuePoolKey({ e2eRun: worst ? "e2e-run-7f3a9c1d2b4e6f80" : undefined }) },
    "queue:moved": {},
    "queue:held": { reason: "recent_opponent", until: QUEUE_T0 + 20_000 },
  };
}
