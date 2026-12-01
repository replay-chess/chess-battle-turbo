// Phase 9 persona states (phase-09 plan 6.8; testing X4): the exact account states P9's e2e specs lease from the pool
// (E2E_POOL_* users and S only; the shared letters A–R only ever gain data and are never reset). Pure data: no Prisma
// import, so Playwright and the web's persona registry (apps/web/e2e/personas/p09.ts) can load it. The writer is
// ./p09-personas.ts (`writeP09Persona`), applied by apps/web/scripts/dev/personas.ts after P1's billing UPDATE, P3's game
// clear, P4's and P5's state.
//
//   challenge-cap   no challenge links of its own (none open, none created in the last 24 h): the 6th-open-link
//                   auto-cancel and the durable 50-a-day cap (CHL-1) start from 0
//   ratings-fresh   no player_ratings rows and no games of its own: the token's `r` claim is the seed rule (or 1500),
//                   the first rated game creates the rows, and the pair cap (game_players_h2h_idx) starts at 0
//   share-cap       no position shares of its own: the durable 20-a-day SP-1 cap starts from 0
//
// Every P9 persona is exact for every P9 table: the challenges it created, its rating rows and its position shares are
// removed (P3 REVIEW shares are P3's and stay). Only `ratings-fresh` also clears the member's games (P3's writer).

export const P09_PERSONA_NAMES = ["challenge-cap", "ratings-fresh", "share-cap"] as const;
export type P09PersonaName = (typeof P09_PERSONA_NAMES)[number];

export interface P09PersonaState {
  name: P09PersonaName;
  description: string;
  /** Design states the persona reaches on real routes (`Board.state`), for the state-coverage check. */
  states: readonly string[];
  /** P3's writer deletes every game the member played (and with it every game_players row of theirs). */
  clearGames: boolean;
  /** Rows removed by writeP09Persona (always all three: a persona is an exact state). */
  clear: { challenges: true; ratings: true; positionShares: true };
}

const CLEAR_ALL = { challenges: true, ratings: true, positionShares: true } as const;

export const P09_PERSONA_STATES: Readonly<Record<P09PersonaName, P09PersonaState>> = Object.freeze({
  "challenge-cap": {
    name: "challenge-cap",
    description: "Active member with no challenge links of their own (none open, none in the last 24 h): the link caps start at 0",
    states: ["V3ChallengeShare.waiting"],
    clearGames: false,
    clear: CLEAR_ALL,
  },
  "ratings-fresh": {
    name: "ratings-fresh",
    description: "Active member with no rating rows and no games: seed-rule ratings, the pair cap at 0, the first rated game creates the rows",
    states: ["V3Queue.searching", "V3MatchFound.countdown"],
    clearGames: true,
    clear: CLEAR_ALL,
  },
  "share-cap": {
    name: "share-cap",
    description: "Active member with no position shares of their own: the 20-a-day share cap starts at 0",
    states: ["V3PositionShare.default"],
    clearGames: false,
    clear: CLEAR_ALL,
  },
});

export function isP09PersonaName(name: string): name is P09PersonaName {
  return (P09_PERSONA_NAMES as readonly string[]).includes(name);
}

export function getP09PersonaState(name: string): P09PersonaState {
  if (!isP09PersonaName(name)) throw new Error(`unknown P9 persona "${name}" (known: ${P09_PERSONA_NAMES.join(", ")})`);
  return P09_PERSONA_STATES[name];
}
