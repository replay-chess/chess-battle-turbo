// Typed P9 HTTP payloads (phase-09 plan §4.4–§4.8, §7.2, §9.4) for the unit tests of pure functions, the design states
// of the demo routes and the size checks. Realistic values from the boards: the V3ChallengeShare link `8KQ2XM7P`,
// martin_k's Blitz 1184 (provisional "?" off), the Opera Game as a legend start, a Clerk avatar URL of the length the
// dev database stores (176 characters), and a review-moment share of a member's own game. Every user-visible state is
// also reached from Postgres rows in the API and e2e tests (WP-F, WP-G, WP-H); these objects never stand in for them.
import type {
  ChallengeAcceptData,
  ChallengeCreateData,
  ChallengePublic,
  ChallengePublicStatus,
} from "../challenges";
import type { SharePositionCreateData, SharePublic } from "../position-share";
import type { PrefsData } from "../preferences";

export const P09_CHALLENGE_CODE = "8KQ2XM7P";
export const P09_CREATOR_REF = "cm1a7rt0q0002ls8d9x0k4vze";
export const P09_GAME_REF = "cm3p9chl0004slzpfriend7g2";
export const P09_SHARE_CODE = "8kq2xh4m";
export const P09_SITE = "https://replay-chess-dev-replaychess007-1069.vercel.app";
export const P09_AVATAR_URL = `https://img.clerk.com/${"eyJ0eXBlIjoicHJveHkiLCJzcmMiOiJodHRwczovL2ltYWdlcy5jbGVyay5kZXYvb2F1dGhfZ29vZ2xlL2ltZ18yZjVu".padEnd(129, "Q")}${P09_CREATOR_REF}`;
export const P09_OPERA_START_FEN = "rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R w KQkq - 0 10";
const CREATED = "2026-11-18T09:30:00.000Z";
const EXPIRES = "2026-11-19T09:30:00.000Z";

/** CHL-2 in each reader-visible status (`legend` = the Opera Game start with a 30 s study). */
export function challengePublicFixture(
  status: ChallengePublicStatus = "open",
  options: { start?: "start" | "legend" | "shared"; worst?: boolean } = {},
): ChallengePublic {
  const start = options.start ?? "start";
  const worst = options.worst ?? false;
  return {
    code: P09_CHALLENGE_CODE,
    status,
    creator: {
      ref: P09_CREATOR_REF,
      username: null,
      displayName: worst ? "Alexandra Konstantinova-Petrovskaya, Jr." : "martin_k",
      initials: worst ? "AK" : "MK",
      avatarUrl: worst ? P09_AVATAR_URL : null,
      rating: 1_184,
      provisional: false,
    },
    tc: worst
      ? { preset: "15+10", initialSeconds: 900, incrementSeconds: 10, label: "15+10", long: "15 min + 10 s per move", group: "rapid" }
      : { preset: "5+3", initialSeconds: 300, incrementSeconds: 3, label: "5+3", long: "5 min + 3 s per move", group: "blitz" },
    rated: true,
    creatorColor: "random",
    startFrom: start,
    position:
      start === "legend"
        ? {
            slug: "morphy-vs-duke-karl-of-brunswick-and-count-isouard-paris-1858",
            name: "Morphy vs Duke Karl of Brunswick and Count Isouard",
            event: "Paris Opera",
            year: 1858,
            sideToMove: "w",
            afterLabel: "After 9…b5",
            fen: P09_OPERA_START_FEN,
          }
        : start === "shared"
          ? { slug: null, name: "From martin_k's game", event: null, year: null, sideToMove: "b", afterLabel: "Move 23", fen: "r2q1rk1/pp2bppp/2n1pn2/3p4/3P4/2NBPN2/PP3PPP/R2Q1RK1 b - - 3 11" }
          : null,
    studySeconds: start === "start" ? 0 : 30,
    expiresAt: EXPIRES,
    createdAt: CREATED,
    gameRef: status === "accepted" ? P09_GAME_REF : null,
  };
}

export function challengeCreateFixture(): ChallengeCreateData {
  return {
    code: P09_CHALLENGE_CODE,
    url: `${P09_SITE}/join/${P09_CHALLENGE_CODE}`,
    expiresAt: EXPIRES,
    challenge: challengePublicFixture("open"),
  };
}

export function challengeAcceptFixture(): ChallengeAcceptData {
  return { gameRef: P09_GAME_REF, you: "b", rated: true };
}

/** SP-2 states: a practice position, a moment of the sharer's own game, a raw FEN with the sharer hidden. */
export function sharePublicFixture(kind: "practice" | "game" | "fen" = "practice", options: { worst?: boolean } = {}): SharePublic {
  const base = {
    code: P09_SHARE_CODE,
    defaultTc: { initialSeconds: 300, incrementSeconds: 0 },
    imageVersion: 1,
    createdAt: CREATED,
  };
  if (kind === "practice") {
    return {
      ...base,
      fen: P09_OPERA_START_FEN,
      sideToMove: "w",
      title: "Morphy vs Duke Karl of Brunswick and Count Isouard, 1858",
      subtitle: "After 9…b5",
      themes: ["development", "open-file", "pin", "sacrifice"],
      note: options.worst
        ? "Find the move Morphy played here. Hint: the knight on c3 is worth less than the time you gain by giving it up now."
        : "Find the move Morphy played here.",
      sharer: { displayName: options.worst ? "Alexandra Konstantinova-Petrovskaya, Jr." : "martin_k", username: null, ref: P09_CREATOR_REF },
      positionSlug: "morphy-vs-duke-karl-of-brunswick-and-count-isouard-paris-1858",
    };
  }
  if (kind === "game") {
    return {
      ...base,
      fen: "r2q1rk1/pp2bppp/2n1pn2/3p4/3P4/2NBPN2/PP3PPP/R2Q1RK1 b - - 3 11",
      sideToMove: "b",
      title: "From martin_k's game",
      subtitle: "Move 11 · Black to move",
      themes: [],
      note: null,
      sharer: { displayName: "martin_k", username: null, ref: P09_CREATOR_REF },
      positionSlug: null,
    };
  }
  return {
    ...base,
    fen: "8/8/4k3/8/2K5/8/4P3/8 w - - 0 1",
    sideToMove: "w",
    title: null,
    subtitle: "White to move",
    themes: [],
    note: null,
    sharer: null,
    positionSlug: null,
  };
}

export function shareCreateFixture(): SharePositionCreateData {
  return { code: P09_SHARE_CODE, url: `${P09_SITE}/s/${P09_SHARE_CODE}` };
}

/** ME-3a: no row yet (defaults, version 0) or a member's saved hub choices. */
export function prefsFixture(state: "fresh" | "saved" = "saved"): PrefsData {
  if (state === "fresh") {
    return {
      prefs: { v: 1, board: {}, pieces: {}, sound: {}, appearance: {}, notifications: {}, play: {} },
      version: 0,
      updatedAt: null,
    };
  }
  return {
    prefs: {
      v: 1,
      board: {},
      pieces: {},
      sound: {},
      appearance: {},
      notifications: {},
      play: {
        lastTab: "online",
        tc: "5+3",
        botStrength: 1200,
        friendStart: "legend",
        friendRated: true,
        onlinePosition: "legend",
        colorBot: "white",
        colorOnline: "random",
      },
    },
    version: 12,
    updatedAt: "2026-11-18T09:41:12.000Z",
  };
}
