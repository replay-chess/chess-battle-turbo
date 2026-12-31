// Phase 12 dev seed (phase-12 plan §6.9; build-plan P12-A2; interface check §1.1 "DB/seed/p12-dev.ts", D-F): the
// tournament and admin states the player and admin boards are checked against, written through the product's own
// pieces wherever the product has one:
//
//   tournaments      slugs from DOM `slugFor(name, referenceId)` (deterministic: the seed is idempotent by slug),
//                    invite codes from DOM `newInviteCode()`, lifecycle times from DOM `lobbyOpensAtFor` /
//                    `lateJoinUntilFor` / `endsAtFor`, every time relative to now; ranks and `finalStandings` from DOM
//                    `rankStandings` (the D12-13 comparator) through A's `buildFinalStandings` (FinalStandingsV1).
//   finished games   the member persona's arena games: P2's `createLiveGame` (mode TOURNAMENT, rated) + the socket's
//                    `finishGame` statement (P3 analysis job, P9 Glicko-2 values computed by the socket's own
//                    `ratedGame.ts`, P12's scoring clause). The moves are legal games played from the tournament
//                    position by a small deterministic mover (chess.js), with %clk clocks and game-core's PGN.
//                    If the scoring clause is not in the finish statement (P12-D not merged), the seed scores the game
//                    with DOM `applyResult` (the clause's reference function); when the clause ran, the seed checks
//                    that it wrote exactly what `applyResult` gives and stops otherwise.
//   live games       IN_PROGRESS games (createLiveGame) with a static checkpoint (P2's `checkpointGame`).
//   standings        the other players' totals are rows (no product writer: an arena of 24 players has ~130 games);
//                    each is the fold of a real result sequence through DOM `scoreSequence`, found by `findSequence`,
//                    so score, games, W/D/L, streak and fire are always consistent with the scoring rules.
//   admin            12 DRAFT positions (moments of the catalogue's own games, replayed with chess.js), 3 legends
//                    without portraits, 20 audit_logs rows across the six activity kinds (P4's `writeAudit`, strict
//                    PII rules), 3 OPEN reports.
//
// Users: 30 synthetic players (the boards' PL names), the `member` persona (knightowl_88), the `trial` persona
// (nimzo_nina, P1's trial5 billing) and a synthetic local admin (users.role = ADMIN). None has a Clerk identity.
// Deviation from plan §6.9 (recorded in the hand-back): their e-mails are `seed+<name>.p12@test.invalid`, not
// `…@seed.replaychess.local`: every seed and persona writer stops at 60 users not ending in `@test.invalid`
// (prisma/seed-guards.ts MAX_TARGET_USERS), the local `replay` database already holds 40, and 33 more would make
// every e2e persona reset refuse the database. The reserved `.invalid` TLD is the exclusion those guards already make.
//
// Run (local Postgres only; there is no flag for any other target):
//   cd packages/db && pnpm exec tsx seed/p12-dev.ts                 # dry run: the plan and what is present
//   cd packages/db && pnpm exec tsx seed/p12-dev.ts --apply         # write what is missing (idempotent by slug)
//   cd packages/db && pnpm exec tsx seed/p12-dev.ts --apply --reset # remove the seed's tournaments, games, audit rows
//                                                                   # and reports, then write them again (fresh times)
// `--member-email <email>` makes an existing local account the `member` persona instead of the synthetic one.
// The states are relative to the time of the run (a lobby "starts in 8 min" only for 8 minutes); `--reset` refreshes
// them. Never run `--reset` while a socket server serves this database's live games of these players.
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Chess, type Square } from "chess.js";
import { buildPgn } from "@repo/game-core/pgn";
import type { PrismaClient } from "#generated";
import { Prisma } from "#generated";
import { MAX_TARGET_USERS, assertUserTripwire } from "../prisma/seed-guards";
import { writeAudit, type AuditEntry } from "../src/audit";
import { createPrismaClient } from "../src/client";
import { createLiveGame } from "../src/games/createLiveGame";
import { buildFinalStandings, type FinalStandingsRowV1 } from "../src/json/tournament";
import { checkpointGame, finishGame, type FinishRatings } from "../src/live";
import { seededRef } from "./builders";
import { isEntryPoint, parseFlags, reportFailure, resolveWriteTarget, SeedGuardError } from "./target";
import { SHARED_LETTER_EMAIL, deleteGamesSql, ts } from "./writer";

// ── Players ──────────────────────────────────────────────────────────────────────────────────────────────────────

export interface SeedPlayer {
  name: string;
  /** Board initials (V4 boards' PL array), else the first letters of the name's words. */
  initials: string;
  /** BLITZ rating the player_ratings row starts from (only written when the player has no row). */
  rating: number;
}

const player = (name: string, initials: string, rating: number): SeedPlayer => ({ name, initials, rating });

/** The 30 synthetic players: the boards' PL names first (V4TournamentLive/Results), then 19 in the same style. */
export const P12_DEV_PLAYERS: readonly SeedPlayer[] = [
  player("vera_b", "VB", 1250),
  player("hypermodern_g", "HG", 1230),
  player("martin_k", "MK", 1212),
  player("lucena_now", "LN", 1192),
  player("opposite_sq", "OS", 1198),
  player("tal_fan_77", "TF", 1203),
  player("e4_enjoyer", "EE", 1166),
  player("bishop_pair_bob", "BB", 1178),
  player("pawnstorm22", "PS", 1221),
  player("knightrider", "KR", 1150),
  player("gm_wannabe", "GW", 1240),
  player("philidor_pos", "PP", 1175),
  player("zugzwang_zoe", "ZZ", 1260),
  player("rook_lift_raj", "RR", 1145),
  player("sicilian_sam", "SS", 1205),
  player("caro_kann_kim", "CK", 1188),
  player("endgame_ellie", "EL", 1232),
  player("fianchetto_fred", "FF", 1159),
  player("blitz_bea", "BE", 1271),
  player("queen_trap_quinn", "QT", 1138),
  player("london_lars", "LL", 1196),
  player("smothered_mo", "SM", 1214),
  player("isolani_ines", "II", 1169),
  player("outpost_oli", "OO", 1182),
  player("dragon_dan", "DD", 1247),
  player("en_passant_pia", "EP", 1157),
  player("kingwalk_ken", "KK", 1201),
  player("tempo_tara", "TT", 1226),
  player("grob_greta", "GG", 1133),
  player("castle_long_cy", "CL", 1219),
];

export const P12_DEV_PERSONAS = {
  /** "knightowl_88 (you)" on the boards. */
  member: player("knightowl_88", "KO", 1184),
  trial: player("nimzo_nina", "NN", 1238),
  admin: player("replay_admin", "RA", 1500),
} as const;
export type P12DevPersona = keyof typeof P12_DEV_PERSONAS;

/** Synthetic accounts only: the reserved `.invalid` TLD (see the header: the user-count guards exclude it). */
export function seedEmail(name: string): string {
  return `seed+${name}.p12@test.invalid`;
}

export const MEMBER = "@member";
export const TRIAL = "@trial";

// ── Positions ────────────────────────────────────────────────────────────────────────────────────────────────────

/** Catalogue positions (P8 seed-content `chess_positions.slug`) with the FEN the design boards use (fallback). */
export const CATALOGUE = {
  opera: { slug: "opera-game", fen: "rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R w KQkq - 0 10", label: "Opera Game, Paris 1858", note: "White to move after 9…b5." },
  kasparov: { slug: "kasparov-topalov-1999", fen: "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24", label: "Kasparov vs Topalov, Wijk aan Zee 1999", note: "White to move." },
  byrne: { slug: "byrne-fischer-1956", fen: "r3r1k1/pp3pbp/1qp3p1/2B5/2BP2b1/Q1n2N2/P4PPP/3R1K1R b - - 3 17", label: "Byrne vs Fischer, New York 1956", note: "Black to move in the Game of the Century." },
  immortal: { slug: "anderssen-kieseritzky-1851", fen: "rnb1k1nr/p2p1ppp/8/1pbN1N1P/4PBP1/3P1Q2/PqP5/R4KR1 w kq - 0 18", label: "Anderssen vs Kieseritzky, London 1851", note: "White to move in the Immortal Game." },
  shirov: { slug: "topalov-shirov-1998", fen: "8/8/4kpp1/3p1b2/p6P/2B5/6P1/6K1 b - - 0 47", label: "Topalov vs Shirov, Linares 1998", note: "Black to move: the most famous bishop move." },
} as const;
export type CatalogueKey = keyof typeof CATALOGUE;

/** The Game of the Century as the catalogue stores it (chess_positions.pgn of byrne-fischer-1956), SAN from move 1. */
export const BYRNE_FISCHER_SANS = (
  "Nf3 Nf6 c4 g6 Nc3 Bg7 d4 O-O Bf4 d5 Qb3 dxc4 Qxc4 c6 e4 Nbd7 Rd1 Nb6 Qc5 Bg4 Bg5 Na4 Qa3 Nxc3 bxc3 Nxe4 Bxe7 " +
  "Qb6 Bc4 Nxc3 Bc5 Rfe8+ Kf1 Be6 Bxb6 Bxc4+ Kg1 Ne2+ Kf1 Nxd4+ Kg1 Ne2+ Kf1 Nc3+ Kg1 axb6 Qb4 Ra4 Qxb6 Nxd1 h3 " +
  "Rxa2 Kh2 Nxf2 Re1 Rxe1 Qd8+ Bf8 Nxe1 Bd5 Nf3 Ne4 Qb8 b5 h4 h5 Ne5 Kg7 Kg1 Bc5+ Kf1 Ng3+ Ke1 Bb4+ Kd1 Bb3+ Kc1 " +
  "Ne2+ Kb1 Nc3+ Kc1 Rc2#"
).split(" ");

/** The five Fischer moments of the Sunday cup: plies played before Black (Fischer) moves. 33 = the catalogue row. */
export const FISCHER_MOMENTS: readonly { ply: number; move: number }[] = [
  { ply: 21, move: 11 },
  { ply: 31, move: 16 },
  { ply: 33, move: 17 },
  { ply: 47, move: 24 },
  { ply: 71, move: 36 },
];

/** The FEN after `plies` SAN moves from `startFen` (throws on an illegal move: the input is a real game). */
export function fenAfter(sans: readonly string[], plies: number, startFen?: string): string {
  const chess = startFen ? new Chess(startFen) : new Chess();
  for (let i = 0; i < plies; i++) chess.move(sans[i]!);
  return chess.fen();
}

/** The SAN moves of a PGN's movetext (tags, comments, move numbers and the result dropped) and its SetUp FEN. */
export function pgnMoves(pgn: string): { sans: string[]; startFen: string | undefined } {
  const fen = /\[FEN "([^"]+)"\]/.exec(pgn)?.[1];
  const body = pgn.replace(/\[[^\]]*\]/g, " ").replace(/\{[^}]*\}/g, " ");
  const sans = body
    .split(/\s+/)
    .map((t) => t.replace(/^\d+\.(\.\.)?/, ""))
    .filter((t) => t !== "" && !/^(1-0|0-1|1\/2-1\/2|\*)$/.test(t) && !/^\d+\.+$/.test(t));
  return { sans, startFen: fen };
}

/**
 * The 12 DRAFT positions: moments of the catalogue games other than the published one (source slug, plies from the
 * game's start). A source whose PGN is missing is replaced by more Byrne–Fischer moments (`DRAFT_FALLBACK_PLIES`).
 */
export const DRAFT_MOMENTS: readonly { source: CatalogueKey; plies: number }[] = [
  { source: "opera", plies: 12 },
  { source: "opera", plies: 26 },
  { source: "kasparov", plies: 40 },
  { source: "kasparov", plies: 50 },
  { source: "kasparov", plies: 60 },
  { source: "byrne", plies: 27 },
  { source: "byrne", plies: 41 },
  { source: "immortal", plies: 20 },
  { source: "immortal", plies: 28 },
  { source: "immortal", plies: 40 },
  { source: "shirov", plies: 2 },
  { source: "shirov", plies: 6 },
];
export const DRAFT_FALLBACK_PLIES: readonly number[] = [5, 9, 13, 15, 19, 23, 29, 35, 39, 43, 51, 55];

// ── Tournaments ──────────────────────────────────────────────────────────────────────────────────────────────────

export type Outcome = "win" | "draw" | "loss";

/** A participant's target totals (the fold of some result sequence; `findSequence` picks one). */
export interface TotalsTarget {
  score: number;
  games: number;
  /** Final streak; absent = any. */
  streak?: number;
  /** Exact W/D/L; absent = any. */
  wdl?: readonly [number, number, number];
}

export interface EntrantSpec {
  /** A P12_DEV_PLAYERS name, MEMBER or TRIAL. */
  who: string;
  totals?: TotalsTarget;
  /** Minutes after the tournament's start the player joined (late entry); default: before the start. */
  lateMin?: number;
}

/** One finished arena game of the member persona, in play order. */
export interface MemberGame {
  opponent: string;
  outcome: Outcome;
  /** For draws: a threefold repetition after at least this many plies (≥ 20 scores, plan §8.1). */
  minPly?: number;
}

export interface TournamentSpec {
  key: string;
  name: string;
  description: string;
  status: "LOBBY" | "ACTIVE" | "COMPLETED" | "CANCELLED";
  visibility: "PUBLIC" | "INVITE";
  clock: "3+2" | "5+3" | "10+0";
  durationMinutes: 30 | 60 | 90;
  maxParticipants: number;
  /** scheduledStartAt relative to the run, in minutes (negative = past). */
  startMin: number;
  positions: readonly ({ catalogue: CatalogueKey } | { fischerMoment: number })[];
  host?: string;
  entrants: readonly EntrantSpec[];
  memberGames?: readonly MemberGame[];
  /** IN_PROGRESS games (static checkpoints): [white, black, plies already played]. */
  liveGames?: readonly (readonly [string, string, number])[];
  /** ACTIVE: endsAt override relative to the run (minutes); default startMin + duration. */
  endMin?: number;
  cancelledReason?: string;
  startDelays?: number;
  /** Plan §6.9's row (the board states this tournament reaches), for the dry run and the hand-back. */
  reaches: string;
}

const t = (score: number, games: number, streak?: number, wdl?: readonly [number, number, number]): TotalsTarget => ({ score, games, streak, wdl });
const e = (who: string, totals?: TotalsTarget, lateMin?: number): EntrantSpec => ({ who, totals, lateMin });

export const P12_DEV_TOURNAMENTS: readonly TournamentSpec[] = [
  {
    key: "friday",
    name: "Friday Opera Arena",
    description: "Arena: play as many games as you can in 60 minutes. Every game starts from Morphy’s position after 9…b5.",
    status: "ACTIVE",
    visibility: "PUBLIC",
    clock: "5+3",
    durationMinutes: 60,
    maxParticipants: 64,
    startMin: -41,
    positions: [{ catalogue: "opera" }],
    entrants: [
      e("vera_b", t(19, 8, 2)),
      e("hypermodern_g", t(16, 7, 0)),
      e(MEMBER),
      e("martin_k", t(13, 7, 0)),
      e("lucena_now", t(12, 6, 2)),
      e("opposite_sq", t(10, 6, 0)),
      e("tal_fan_77", t(9, 5, 0)),
      e("e4_enjoyer", t(8, 6, 0)),
      e("bishop_pair_bob", t(7, 5, 0)),
      e("pawnstorm22", t(6, 4, 0)),
      e("knightrider", t(5, 5, 0)),
      e("gm_wannabe", t(4, 3, 0)),
      e("zugzwang_zoe", t(4, 4, 0)),
      e("sicilian_sam", t(4, 3, 1)),
      e("caro_kann_kim", t(3, 4, 0)),
      e("endgame_ellie", t(3, 2, 0)),
      e("fianchetto_fred", t(2, 3, 0)),
      e("blitz_bea", t(2, 2, 0)),
      e("queen_trap_quinn", t(2, 4, 0)),
      e("london_lars", t(1, 2, 0), 6),
      e("smothered_mo", t(1, 3, 0), 4),
      e("isolani_ines", t(0, 2, 0), 9),
      e("outpost_oli", t(0, 1, 0), 22),
      e("dragon_dan", t(0, 0, 0), 37),
    ],
    // 14 pts in 6 games, streak 1 ("knightowl_88 (you) · 3rd · 14 pts"): 2 + 2 + 4 + 4 + 0 + 2.
    memberGames: [
      { opponent: "pawnstorm22", outcome: "win" },
      { opponent: "e4_enjoyer", outcome: "win" },
      { opponent: "bishop_pair_bob", outcome: "win" },
      { opponent: "tal_fan_77", outcome: "win" },
      { opponent: "vera_b", outcome: "loss" },
      { opponent: "opposite_sq", outcome: "win" },
    ],
    liveGames: [
      ["vera_b", "hypermodern_g", 2],
      ["martin_k", "lucena_now", 6],
      ["opposite_sq", "tal_fan_77", 9],
      ["e4_enjoyer", "bishop_pair_bob", 4],
      ["pawnstorm22", "knightrider", 12],
      ["gm_wannabe", "zugzwang_zoe", 3],
      ["sicilian_sam", "caro_kann_kim", 7],
      ["endgame_ellie", "fianchetto_fred", 10],
      ["blitz_bea", "queen_trap_quinn", 5],
    ],
    reaches: "live arena idle (member 3rd, 14 pts, 6 games), not_participant, list LIVE, 9 games live",
  },
  {
    key: "sunday",
    name: "Sunday Fischer Cup",
    description: "Five Fischer positions, one per round of the arena. Black to move in the Game of the Century.",
    status: "LOBBY",
    visibility: "PUBLIC",
    clock: "5+3",
    durationMinutes: 60,
    maxParticipants: 32,
    startMin: 45,
    positions: FISCHER_MOMENTS.map((_, i) => ({ fischerMoment: i })),
    host: "vera_b",
    entrants: [
      "vera_b", "hypermodern_g", TRIAL, "lucena_now", "martin_k", "opposite_sq", "tal_fan_77", "e4_enjoyer", "sicilian_sam",
      "caro_kann_kim", "endgame_ellie", "fianchetto_fred", "london_lars", "smothered_mo", "outpost_oli", "kingwalk_ken",
      "tempo_tara", "castle_long_cy",
    ].map((who) => e(who)),
    reaches: "lobby joined (trial), not_joined (member), host (vera_b), join default, list LOBBY",
  },
  {
    key: "tal",
    name: "Tal Attack Night",
    description: "Sharp attacking chess in the spirit of Tal: the Immortal Game, sacrifice after sacrifice.",
    status: "LOBBY",
    visibility: "PUBLIC",
    clock: "3+2",
    durationMinutes: 60,
    maxParticipants: 48,
    startMin: 26 * 60,
    positions: [{ catalogue: "immortal" }],
    entrants: ["zugzwang_zoe", "dragon_dan", "blitz_bea", "rook_lift_raj", "philidor_pos", "grob_greta", "en_passant_pia", "isolani_ines", "queen_trap_quinn"].map((who) => e(who)),
    reaches: "list UPCOMING, join default",
  },
  {
    key: "endgame",
    name: "Endgame Evening: …Bh3!!",
    description: "One endgame, many tries. Can you hold or convert the most famous bishop move?",
    status: "LOBBY",
    visibility: "PUBLIC",
    clock: "10+0",
    durationMinutes: 60,
    maxParticipants: 24,
    startMin: 8,
    positions: [{ catalogue: "shirov" }],
    entrants: ["endgame_ellie", "lucena_now", "opposite_sq", "philidor_pos"].map((who) => e(who)),
    reaches: "join starting_soon",
  },
  {
    key: "invite",
    name: "Invite-only Duel",
    description: "A private two-player arena. Only people with the invite link can join.",
    status: "LOBBY",
    visibility: "INVITE",
    clock: "5+3",
    durationMinutes: 30,
    maxParticipants: 2,
    startMin: 180,
    positions: [{ catalogue: "kasparov" }],
    entrants: [e("dragon_dan"), e("zugzwang_zoe")],
    reaches: "join full (2/2), unlisted (not in the public list)",
  },
  {
    key: "late",
    name: "Late Entry Closed",
    description: "A short arena whose late entry has already closed.",
    status: "ACTIVE",
    visibility: "PUBLIC",
    clock: "3+2",
    durationMinutes: 30,
    maxParticipants: 16,
    startMin: -25,
    endMin: 5,
    positions: [{ catalogue: "opera" }],
    entrants: [
      e("blitz_bea", t(6, 4, 0)),
      e("kingwalk_ken", t(4, 3, 0)),
      e("tempo_tara", t(3, 3, 0)),
      e("smothered_mo", t(2, 2, 0)),
      e("castle_long_cy", t(2, 1, 1)),
      e("grob_greta", t(0, 2, 0)),
    ],
    reaches: "join closed (lateJoinUntil 5 min ago), arena registration closed copy",
  },
  {
    key: "october",
    name: "October Kasparov Open",
    description: "Kasparov's Immortal from Wijk aan Zee 1999: find 24.Rxd4!! or defend against it.",
    status: "COMPLETED",
    visibility: "PUBLIC",
    clock: "5+3",
    durationMinutes: 60,
    maxParticipants: 64,
    startMin: -(8 * 24 * 60 + 60),
    positions: [{ catalogue: "kasparov" }],
    entrants: [
      e("vera_b", t(21, 9, 0)),
      e("hypermodern_g", t(12, 7)),
      e(MEMBER),
      e("martin_k", t(12, 7)),
      e("lucena_now", t(17, 8, 0)),
      e("opposite_sq", t(9, 6)),
      e("tal_fan_77", t(8, 5)),
      e("e4_enjoyer", t(7, 6)),
      e("bishop_pair_bob", t(6, 5)),
      e("pawnstorm22", t(5, 4)),
      e("knightrider", t(4, 5)),
      e("gm_wannabe", t(3, 3)),
      e("philidor_pos", t(11, 7)),
      e("zugzwang_zoe", t(10, 6)),
      e("rook_lift_raj", t(9, 7)),
      e("sicilian_sam", t(8, 6)),
      e("caro_kann_kim", t(8, 7)),
      e("endgame_ellie", t(7, 5)),
      e("fianchetto_fred", t(6, 6)),
      e("blitz_bea", t(6, 4)),
      e("queen_trap_quinn", t(5, 6)),
      e("london_lars", t(5, 5)),
      e("smothered_mo", t(4, 4)),
      e("isolani_ines", t(4, 6)),
      e("outpost_oli", t(3, 4)),
      e("dragon_dan", t(3, 5)),
      e("en_passant_pia", t(2, 3)),
      e("kingwalk_ken", t(2, 4)),
      e("tempo_tara", t(1, 3)),
      e("grob_greta", t(1, 2)),
      e("castle_long_cy", t(0, 2)),
    ],
    // 3rd of 31 with 14 pts, 4W 1D 1L: 2 + 2 + 4 + 4 + 2 (draw on fire, ≥ 20 plies) + 0.
    memberGames: [
      { opponent: "pawnstorm22", outcome: "win" },
      { opponent: "knightrider", outcome: "win" },
      { opponent: "e4_enjoyer", outcome: "win" },
      { opponent: "tal_fan_77", outcome: "win" },
      { opponent: "martin_k", outcome: "draw", minPly: 24 },
      { opponent: "vera_b", outcome: "loss" },
    ],
    reaches: "results default (member 3rd of 31, 14 pts, 4W 1D 1L; 6 scored games), list FINISHED",
  },
  {
    key: "morphy",
    name: "Morphy Blitz #12",
    description: "Morphy's Opera Game, blitz edition.",
    status: "COMPLETED",
    visibility: "PUBLIC",
    clock: "3+2",
    durationMinutes: 60,
    maxParticipants: 32,
    startMin: -(15 * 24 * 60 + 60),
    positions: [{ catalogue: "opera" }],
    entrants: [
      e("martin_k", t(15, 7)),
      e("lucena_now", t(13, 7)),
      e("hypermodern_g", t(12, 6)),
      e("philidor_pos", t(11, 7)),
      e("zugzwang_zoe", t(10, 6)),
      e("dragon_dan", t(9, 5)),
      e("blitz_bea", t(8, 6)),
      e("sicilian_sam", t(7, 5)),
      e("caro_kann_kim", t(6, 6)),
      e("tal_fan_77", t(5, 4)),
      e(MEMBER, t(0, 0)),
      e("e4_enjoyer", t(6, 5)),
      e("gm_wannabe", t(5, 3)),
      e("rook_lift_raj", t(4, 4)),
      e("endgame_ellie", t(4, 5)),
      e("london_lars", t(3, 3)),
      e("smothered_mo", t(2, 4)),
      e("outpost_oli", t(2, 2)),
      e("kingwalk_ken", t(1, 3)),
      e("tempo_tara", t(1, 2)),
      e("grob_greta", t(0, 2)),
      e("castle_long_cy", t(0, 3)),
    ],
    reaches: "results no_games (member joined, 0 games), list FINISHED",
  },
  {
    key: "cancelled",
    name: "Cancelled Arena",
    description: "Not enough players joined, so this arena was cancelled.",
    status: "CANCELLED",
    visibility: "PUBLIC",
    clock: "5+3",
    durationMinutes: 30,
    maxParticipants: 16,
    startMin: -120,
    positions: [{ catalogue: "opera" }],
    entrants: [e("queen_trap_quinn")],
    cancelledReason: "not_enough_players",
    startDelays: 1,
    reaches: "cancelled redirect + toast",
  },
];

export function tournamentRef(key: string): string {
  return seededRef("tournament", `p12-dev:${key}`);
}

// ── Pure helpers ─────────────────────────────────────────────────────────────────────────────────────────────────

/** The parts of DOM `@repo/domain/tournaments` the seed uses (loaded by file URL: packages/db does not depend on it). */
export interface Totals {
  score: number;
  gamesPlayed: number;
  wins: number;
  draws: number;
  losses: number;
  streak: number;
  fire: boolean;
}
export interface ScoringRules {
  v: 1;
  win: 2;
  draw: 1;
  fire: boolean;
  earlyDrawPly: number;
}
export interface Scored {
  points: number;
  streak: number;
  fire: boolean;
  earlyDraw: boolean;
}
export interface TournamentDomain {
  DEFAULT_SCORING: Readonly<ScoringRules>;
  EMPTY_TOTALS: Readonly<Totals>;
  slugFor(name: string, seed: string, attempt?: number): string;
  newInviteCode(): string;
  rankStandings<T extends { score: number; gamesPlayed: number; joinOrder: number | null }>(rows: readonly T[]): (T & { rank: number })[];
  applyResult(t: Totals, o: Outcome, plyCount: number, s: ScoringRules): { totals: Totals; scored: Scored };
  scoreSequence(games: readonly { outcome: Outcome; plyCount: number }[], s: ScoringRules): { totals: Totals; awards: Scored[] };
  legacyPoints(o: Outcome): number;
  lobbyOpensAtFor(startsAt: Date): Date;
  lateJoinUntilFor(endsAt: Date): Date;
  endsAtFor(startedAt: Date, durationMinutes: number): Date;
  ratingPoolFor(tc: { initialSeconds: number; incrementSeconds: number }): "BULLET" | "BLITZ" | "RAPID";
  TOURNAMENT_CLOCKS: Record<string, { initialSeconds: number; incrementSeconds: number }>;
  DELETED_PLAYER_NAME: string;
}

/** Plies a synthetic (row-only) result is assumed to have lasted: every draw scores. */
export const SYNTHETIC_PLY = 40;

/**
 * A result sequence whose fold through `scoreSequence` meets `target`, containing at least `need` wins/draws/losses
 * (the results of the member persona's games against this player). Deterministic: the search starts at an offset
 * derived from `salt`, so players with the same target get different sequences. Null when none exists.
 */
export function findSequence(
  target: TotalsTarget,
  dom: Pick<TournamentDomain, "scoreSequence" | "DEFAULT_SCORING">,
  need: { w: number; d: number; l: number } = { w: 0, d: 0, l: 0 },
  salt = "",
): Outcome[] | null {
  const n = target.games;
  if (n === 0) return target.score === 0 ? [] : null;
  if (n > 12) throw new RangeError("findSequence: at most 12 games");
  const total = 3 ** n;
  const start = parseInt(createHash("sha256").update(salt).digest("hex").slice(0, 8), 16) % total;
  const ORDER: readonly Outcome[] = ["win", "loss", "draw"];
  for (let i = 0; i < total; i++) {
    let k = (start + i) % total;
    const seq: Outcome[] = [];
    for (let j = 0; j < n; j++) {
      seq.push(ORDER[k % 3]!);
      k = Math.floor(k / 3);
    }
    const tot = dom.scoreSequence(seq.map((outcome) => ({ outcome, plyCount: SYNTHETIC_PLY })), dom.DEFAULT_SCORING).totals;
    if (tot.score !== target.score) continue;
    if (target.streak !== undefined && tot.streak !== target.streak) continue;
    if (target.wdl && (tot.wins !== target.wdl[0] || tot.draws !== target.wdl[1] || tot.losses !== target.wdl[2])) continue;
    if (tot.wins < need.w || tot.draws < need.d || tot.losses < need.l) continue;
    return seq;
  }
  return null;
}

/** "vera_b" → "VB"; "knightrider" → "KN". Used for names without board initials (B7 has its own copy). */
export function initialsOf(name: string): string {
  const words = name.split(/[^A-Za-z0-9]+/).filter((w) => /[A-Za-z]/.test(w));
  if (words.length >= 2) return `${words[0]![0]}${words[1]![0]}`.toUpperCase();
  const w = words[0] ?? "?";
  return w.slice(0, 2).toUpperCase();
}

/** A deterministic PRNG (mulberry32) from a string seed. */
export function rngFrom(seed: string): () => number {
  let a = parseInt(createHash("sha256").update(seed).digest("hex").slice(0, 8), 16) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

// ── The mover: legal games from a tournament position ───────────────────────────────────────────────────────────

const VALUE: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

function material(chess: Chess, color: "w" | "b"): number {
  let n = 0;
  for (const row of chess.board()) for (const sq of row) if (sq && sq.color === color) n += VALUE[sq.type]!;
  return n;
}

interface VerboseMove {
  from: Square;
  to: Square;
  piece: string;
  captured?: string;
  promotion?: string;
  flags: string;
  san: string;
}

function verbose(chess: Chess): VerboseMove[] {
  return chess.moves({ verbose: true }) as VerboseMove[];
}

/** A one-ply judgement: material won, mate, and the moved piece left en prise. Ties broken by `rng`. */
function strongMove(chess: Chess, rng: () => number): VerboseMove {
  const me = chess.turn();
  const opp = me === "w" ? "b" : "w";
  let best: VerboseMove | null = null;
  let bestScore = -Infinity;
  for (const m of verbose(chess)) {
    let s = (m.captured ? VALUE[m.captured]! : 0) + (m.promotion ? VALUE[m.promotion]! - 1 : 0);
    chess.move({ from: m.from, to: m.to, promotion: m.promotion });
    if (chess.isCheckmate()) s += 1000;
    else if (chess.isDraw()) s -= 20;
    else if (chess.isAttacked(m.to, opp)) {
      const moved = VALUE[m.promotion ?? m.piece]!;
      s -= chess.isAttacked(m.to, me) ? Math.max(0, moved - (m.captured ? VALUE[m.captured]! : 0)) * 0.6 : moved;
    }
    chess.undo();
    s += rng() * 0.8;
    if (s > bestScore) {
      bestScore = s;
      best = m;
    }
  }
  if (!best) throw new Error("strongMove: no legal move");
  return best;
}

function randomMove(chess: Chess, rng: () => number): VerboseMove {
  const moves = verbose(chess);
  return moves[Math.floor(rng() * moves.length)]!;
}

const uciOf = (m: { from: string; to: string; promotion?: string }) => `${m.from}${m.to}${m.promotion ?? ""}`;

export interface PlayedGame {
  uci: string[];
  sans: string[];
  finalFen: string;
  method: "checkmate" | "resignation" | "threefold";
  winner: "w" | "b" | null;
  /** Mover's remaining ms after each ply (5+3: 300 000 ms − think + 3 000 ms). */
  clocksMs: number[];
  whiteTimeMs: number;
  blackTimeMs: number;
  /** Sum of the think times (ms): the game's playing time after the study phase. */
  playedMs: number;
}

/** Simulated clocks: 1–7 s per move (never below one second left), increment added after the move. */
export function clocksFor(plies: number, startTurn: "w" | "b", initialSeconds: number, incrementSeconds: number, rng: () => number) {
  const left = { w: initialSeconds * 1000, b: initialSeconds * 1000 };
  const clocksMs: number[] = [];
  let playedMs = 0;
  let side = startTurn;
  for (let i = 0; i < plies; i++) {
    const think = Math.min(Math.round((1000 + rng() * 6000) / 100) * 100, Math.max(0, left[side] - 1000));
    left[side] = left[side] - think + incrementSeconds * 1000;
    clocksMs.push(left[side]);
    playedMs += think;
    side = side === "w" ? "b" : "w";
  }
  return { clocksMs, whiteTimeMs: left.w, blackTimeMs: left.b, playedMs };
}

/** Drives the position into a threefold repetition with reversible piece moves; false when none exists. */
function repeatThreefold(chess: Chess, uci: string[], sans: string[]): boolean {
  const quiet = () => verbose(chess).filter((m) => !m.captured && m.piece !== "p" && !/[kqep]/.test(m.flags));
  for (const a of quiet()) {
    const ma = chess.move({ from: a.from, to: a.to });
    if (chess.isGameOver()) {
      chess.undo();
      continue;
    }
    for (const b of quiet()) {
      const cycle = [
        { from: b.from, to: b.to },
        { from: a.to, to: a.from },
        { from: b.to, to: b.from },
        { from: a.from, to: a.to },
      ];
      const done: string[] = [];
      const doneSan: string[] = [];
      let ok = true;
      // a is played; b, a back, b back, then twice more around the loop: the start position occurs three times.
      for (let k = 0; k < 11 && ok; k++) {
        const mv = cycle[k % 4]!;
        try {
          const r = chess.move(mv);
          done.push(uciOf(mv));
          doneSan.push(r.san);
        } catch {
          ok = false;
          break;
        }
        if (chess.isThreefoldRepetition()) {
          uci.push(uciOf({ from: a.from, to: a.to }), ...done);
          sans.push(ma.san, ...doneSan);
          return true;
        }
        if (chess.isGameOver()) ok = false;
      }
      for (let k = 0; k < done.length; k++) chess.undo();
    }
    chess.undo();
  }
  return false;
}

/**
 * A legal game from `fen`: the winner plays the one-ply judgement, the loser mostly random moves, until the loser is
 * mated or (from ply `minPly`) is at least 4 points of material worse off than at the start and resigns. A draw:
 * both sides play the judgement for `minPly` plies, then repeat the position three times. Retries with a new seed
 * until the game ends as asked (a stalemate, an early mate of the wrong side, …).
 */
export function playGame(input: {
  fen: string;
  outcome: { winner: "w" | "b" } | { draw: true };
  seed: string;
  minPly?: number;
  initialSeconds: number;
  incrementSeconds: number;
}): PlayedGame {
  const minPly = input.minPly ?? 24;
  for (let attempt = 0; attempt < 60; attempt++) {
    const rng = rngFrom(`${input.seed}:${attempt}`);
    const chess = new Chess(input.fen);
    const startTurn = chess.turn();
    const uci: string[] = [];
    const sans: string[] = [];
    const winner = "winner" in input.outcome ? input.outcome.winner : null;
    const loser = winner === "w" ? "b" : winner === "b" ? "w" : null;
    const edge0 = winner ? material(chess, winner) - material(chess, loser!) : 0;
    let result: PlayedGame["method"] | null = null;
    for (let ply = 0; ply < 160; ply++) {
      if (winner === null && ply >= minPly) {
        if (repeatThreefold(chess, uci, sans)) result = "threefold";
        break;
      }
      const side = chess.turn();
      const m = winner === null || side === winner || rng() < 0.15 ? strongMove(chess, rng) : randomMove(chess, rng);
      const r = chess.move({ from: m.from, to: m.to, promotion: m.promotion });
      uci.push(uciOf(m));
      sans.push(r.san);
      if (chess.isCheckmate()) {
        if (side === winner) result = "checkmate";
        break;
      }
      if (chess.isGameOver()) break;
      if (winner && ply + 1 >= minPly && material(chess, winner) - material(chess, loser!) - edge0 >= 4) {
        result = "resignation";
        break;
      }
    }
    if (!result) continue;
    const clocks = clocksFor(uci.length, startTurn, input.initialSeconds, input.incrementSeconds, rng);
    return { uci, sans, finalFen: chess.fen(), method: result, winner, ...clocks };
  }
  throw new SeedGuardError(`could not play a ${"winner" in input.outcome ? `${input.outcome.winner} win` : "draw"} from ${input.fen}`);
}

/** The first `plies` moves of a game both sides play with the judgement (the static checkpoint of a live game). */
export function playOpening(fen: string, plies: number, seed: string): { uci: string[]; finalFen: string } {
  for (let attempt = 0; attempt < 20; attempt++) {
    const rng = rngFrom(`${seed}:${attempt}`);
    const chess = new Chess(fen);
    const uci: string[] = [];
    let over = false;
    for (let i = 0; i < plies; i++) {
      const m = strongMove(chess, rng);
      chess.move({ from: m.from, to: m.to, promotion: m.promotion });
      uci.push(uciOf(m));
      if (chess.isGameOver()) {
        over = true;
        break;
      }
    }
    if (!over) return { uci, finalFen: chess.fen() };
  }
  throw new SeedGuardError(`could not play ${plies} plies from ${fen} without ending the game`);
}

// ── Admin data ───────────────────────────────────────────────────────────────────────────────────────────────────

/** Three real players the admin console lists as "need portraits" (no profilePhotoUrl; not visible to members yet). */
export const P12_DEV_LEGENDS = [
  { slug: "mikhail-tal", name: "Mikhail Tal", era: "Soviet Era", eraKey: "soviet", nationality: "LAT", birthYear: 1936, deathYear: 1992, peakRating: 2705,
    shortDescription: "8th World Champion (1960-1961), the Magician from Riga, famous for daring sacrifices." },
  { slug: "jose-raul-capablanca", name: "José Raúl Capablanca", era: "Classical Era", eraKey: "classical", nationality: "CUB", birthYear: 1888, deathYear: 1942, peakRating: null,
    shortDescription: "3rd World Champion (1921-1927), celebrated for clear positional play and flawless endgames." },
  { slug: "judit-polgar", name: "Judit Polgár", era: "Modern Era", eraKey: "modern", nationality: "HUN", birthYear: 1976, deathYear: null, peakRating: 2735,
    shortDescription: "The strongest woman in chess history, who reached the world top ten in 2005." },
] as const;

/** The 20 activity rows (plan §10.3 actions; six kinds: tournament, billing, content, account, moderation, system). */
export interface AuditSpec {
  n: number;
  minutesAgo: number;
  entry: Omit<AuditEntry, "at" | "requestId" | "actorUserId"> & { actor?: "admin" };
}
const TOURNAMENT_ROW = (slugKey: string) => ({ targetType: "tournament", slugKey });
export const P12_DEV_AUDIT: readonly (AuditSpec & { slugKey?: string })[] = [
  { n: 1, minutesAgo: 41, ...TOURNAMENT_ROW("friday"), entry: { category: "TOURNAMENT", action: "tournament.started", actorKind: "SYSTEM", meta: { players: 24 } } },
  { n: 2, minutesAgo: 25, ...TOURNAMENT_ROW("late"), entry: { category: "TOURNAMENT", action: "tournament.started", actorKind: "SYSTEM", meta: { players: 6 } } },
  { n: 3, minutesAgo: 3 * 24 * 60, ...TOURNAMENT_ROW("sunday"), entry: { category: "TOURNAMENT", action: "tournament.created", actorKind: "ADMIN", actor: "admin", meta: {} } },
  { n: 4, minutesAgo: 2 * 24 * 60, ...TOURNAMENT_ROW("tal"), entry: { category: "TOURNAMENT", action: "tournament.created", actorKind: "ADMIN", actor: "admin", meta: {} } },
  { n: 5, minutesAgo: 26 * 60, ...TOURNAMENT_ROW("endgame"), entry: { category: "TOURNAMENT", action: "tournament.created", actorKind: "ADMIN", actor: "admin", meta: {} } },
  { n: 6, minutesAgo: 8 * 24 * 60 - 3, ...TOURNAMENT_ROW("october"), entry: { category: "TOURNAMENT", action: "tournament.finalized", actorKind: "SYSTEM", meta: { players: 31, games: 0 } } },
  { n: 7, minutesAgo: 15 * 24 * 60 - 3, ...TOURNAMENT_ROW("morphy"), entry: { category: "TOURNAMENT", action: "tournament.finalized", actorKind: "SYSTEM", meta: { players: 22, games: 0 } } },
  { n: 8, minutesAgo: 110, ...TOURNAMENT_ROW("cancelled"), entry: { category: "TOURNAMENT", action: "tournament.cancelled", actorKind: "SYSTEM", meta: { reason: "not_enough_players" } } },
  { n: 9, minutesAgo: 52, entry: { category: "BILLING", action: "billing.payment_failed", actorKind: "WEBHOOK", targetType: "user", meta: { username: "smothered_mo" } } },
  { n: 10, minutesAgo: 5 * 24 * 60, entry: { category: "BILLING", action: "billing.payment_failed", actorKind: "WEBHOOK", targetType: "user", meta: {} } },
  { n: 11, minutesAgo: 83, entry: { category: "CONTENT", action: "admin.position_updated", actorKind: "ADMIN", actor: "admin", targetType: "position", meta: { title: "Topalov vs Shirov", fields: ["blurb"] } } },
  { n: 12, minutesAgo: 4 * 60, entry: { category: "CONTENT", action: "admin.position_created", actorKind: "ADMIN", actor: "admin", targetType: "position", meta: { title: "Kasparov vs Topalov, move 25", fields: ["fen", "title"] } } },
  { n: 13, minutesAgo: 4 * 60 + 7, entry: { category: "CONTENT", action: "admin.position_created", actorKind: "ADMIN", actor: "admin", targetType: "position", meta: { title: "Opera Game, move 7", fields: ["fen", "title"] } } },
  { n: 14, minutesAgo: 155, entry: { category: "CONTENT", action: "admin.legend_updated", actorKind: "ADMIN", actor: "admin", targetType: "legend", meta: { name: "Mikhail Tal", fields: ["bio"] } } },
  { n: 15, minutesAgo: 6 * 60, entry: { category: "CONTENT", action: "admin.legend_created", actorKind: "ADMIN", actor: "admin", targetType: "legend", meta: { name: "Judit Polgár", fields: ["name", "era"] } } },
  { n: 16, minutesAgo: 120, entry: { category: "ACCOUNT", action: "account.created", actorKind: "WEBHOOK", targetType: "user", meta: { signupSource: "/legends/positions/kasparov-topalov-1999" } } },
  { n: 17, minutesAgo: 9 * 60, entry: { category: "ACCOUNT", action: "account.created", actorKind: "WEBHOOK", targetType: "user", meta: { signupSource: "/legends/positions" } } },
  { n: 18, minutesAgo: 2 * 24 * 60 + 30, entry: { category: "ACCOUNT", action: "account.created", actorKind: "WEBHOOK", targetType: "user", meta: { signupSource: "/" } } },
  { n: 19, minutesAgo: 3 * 60, entry: { category: "MODERATION", action: "moderation.report_resolved", actorKind: "ADMIN", actor: "admin", targetType: "report", meta: { action: "dismiss", targetType: "position" } } },
  { n: 20, minutesAgo: 190, entry: { category: "SYSTEM", action: "backfill.usernames", actorKind: "SYSTEM", targetType: "backfill", meta: { candidates: 12, changed: 12 } } },
];
export const auditRequestId = (n: number) => `seed-p12-${String(n).padStart(2, "0")}`;

/** Three OPEN reports: a position, a user name, a game. */
export const P12_DEV_REPORTS = [
  { key: "position", reporter: "martin_k", targetType: "POSITION", reason: "BETTER_MOVE", note: "I think 24.Rxd4 is not the only win here; the engine likes Qxf7+ too.", minutesAgo: 95 },
  { key: "user", reporter: "lucena_now", targetType: "USER", reason: "INAPPROPRIATE_NAME", note: "Username suggests a title this player does not hold.", minutesAgo: 6 * 60 },
  { key: "game", reporter: MEMBER, targetType: "GAME", reason: "CHEATING", note: "Perfect accuracy after being lost for twenty moves.", minutesAgo: 14 },
] as const;
export const reportRef = (key: string) => seededRef("report", `p12-dev:${key}`);

// ── Product modules loaded by file URL (packages/db depends on neither) ─────────────────────────────────────────

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..", "..");
const at = (rel: string) => pathToFileURL(path.join(REPO, rel)).href;

export async function loadTournamentDomain(): Promise<TournamentDomain> {
  return (await import(at("packages/domain/src/tournaments/index.ts"))) as unknown as TournamentDomain;
}

interface PoolRating {
  rating: number;
  rd: number;
  vol: number;
  games: number;
  peak: number | null;
  peakAt: number | null;
  updatedAt: number | null;
  exact: boolean;
  row: boolean;
  seededFrom: string | null;
  seedRating: number | null;
  seedRd: number | null;
}
interface RatingModules {
  defaultRating(): PoolRating;
  ratingOfRow(row: { rating: number; rd: number; volatility: number; games: number; peak: number | null; peakAt: Date | null;
    seededFrom: string | null; seedRating: number | null; seedRd: number | null; updatedAt: Date }): PoolRating;
  ratedSideOf(userId: bigint, userRef: string, value: PoolRating, startAt: number): unknown;
  sessionRatingOf(input: { pool: string; startFen: string; startAt: number; w: unknown; b: unknown }): unknown;
  finishPlanOf(sr: unknown, winner: "w" | "b" | null, endedAt: Date): { input: FinishRatings; updates: { w: { before: number }; b: { before: number } } };
}

/** The socket's own rating context (apps/web-socket/src/game/ratedGame.ts, ratingCache.ts): what a live game writes. */
async function loadRatingModules(): Promise<RatingModules> {
  const [rated, cache] = await Promise.all([
    import(at("apps/web-socket/src/game/ratedGame.ts")),
    import(at("apps/web-socket/src/game/ratingCache.ts")),
  ]);
  return { ...(cache as object), ...(rated as object) } as RatingModules;
}

// ── Database ─────────────────────────────────────────────────────────────────────────────────────────────────────

type Db = PrismaClient;
type Sql = Prisma.Sql;

export interface SeedUser {
  id: bigint;
  ref: string;
  name: string;
  initials: string;
  rating: number;
}

/**
 * The user-count tripwire for this seed: 60 users not ending in `@test.invalid` (target.ts `checkTripwire`, whose
 * exclusion this seed's own synthetic users fall under), before any write.
 */
async function tripwire(db: Db): Promise<number> {
  const rows = await db.$queryRaw<{ n: bigint }[]>(
    Prisma.sql`SELECT count(*)::bigint AS n FROM users WHERE COALESCE(email, '') NOT LIKE '%@test.invalid'`,
  );
  const n = rows[0]?.n ?? -1n;
  assertUserTripwire(n, MAX_TARGET_USERS);
  return Number(n);
}

/** P1's billing personas (WEB/e2e/personas/p01.ts, pure) as the persona writer stores them. */
async function billingSql(userId: bigint, email: string, persona: "member" | "trial5", now: Date): Promise<Sql> {
  const p01 = (await import(at("apps/web/e2e/personas/p01.ts"))) as {
    P01_PERSONAS: Record<string, { billing(now: Date): { plan: string | null; planInterval: string | null; hasSubscription: boolean;
      subscriptionStatus: string | null; subscriptionProductId: string | null; currentPeriodEnd: Date | null; cancelAtPeriodEnd: boolean;
      subscriptionUpdatedAt: Date | null; trialStartedAt: Date | null; trialEndsAt: Date | null } }>;
  };
  const b = p01.P01_PERSONAS[persona]!.billing(now);
  const subId = b.hasSubscription ? `seed_p12_${createHash("sha256").update(email).digest("hex").slice(0, 16)}` : null;
  return Prisma.sql`
    UPDATE users SET plan = ${b.plan}, "planInterval" = ${b.planInterval}, "subscriptionId" = ${subId},
           "subscriptionStatus" = ${b.subscriptionStatus}, "subscriptionProductId" = ${b.subscriptionProductId},
           "currentPeriodEnd" = ${ts(b.currentPeriodEnd)}, "cancelAtPeriodEnd" = ${b.cancelAtPeriodEnd},
           "subscriptionUpdatedAt" = ${ts(b.subscriptionUpdatedAt)}, "trialStartedAt" = ${ts(b.trialStartedAt)},
           "trialEndsAt" = ${ts(b.trialEndsAt)}, "updatedAt" = (now() AT TIME ZONE 'UTC')
     WHERE id = ${userId} AND "subscriptionStatus" IS DISTINCT FROM ${b.subscriptionStatus}`;
}

async function readUser(db: Db, email: string): Promise<{ id: bigint; ref: string; name: string; role: string } | null> {
  const rows = await db.$queryRaw<{ id: bigint; ref: string; name: string; role: string }[]>(
    Prisma.sql`SELECT id, "referenceId" AS ref, name, role::text AS role FROM users WHERE email = ${email}`,
  );
  return rows[0] ?? null;
}

/** A synthetic user (idempotent by e-mail): users + user_stats rows, a username when free, P1 billing, a BLITZ row. */
async function ensureSynthetic(db: Db, p: SeedPlayer, opts: { billing: "member" | "trial5"; admin?: boolean; now: Date }): Promise<SeedUser> {
  const email = seedEmail(p.name);
  const ref = seededRef("user", email);
  await db.$executeRaw(Prisma.sql`
    WITH u AS (
      INSERT INTO users ("referenceId", code, "googleId", email, name, "isActive", onboarded, "onboardingStep", "onboardedAt",
                         "signupSource", "createdAt", "updatedAt")
      VALUES (${ref}, ${`SEED_P12_${p.name.toUpperCase()}`}, ${`seed_p12_${p.name}`}, ${email}, ${p.name}, true, true, 'DONE',
              (now() AT TIME ZONE 'UTC') - interval '40 days', 'seed:p12', (now() AT TIME ZONE 'UTC') - interval '40 days',
              (now() AT TIME ZONE 'UTC'))
      ON CONFLICT DO NOTHING
      RETURNING id
    )
    INSERT INTO user_stats ("referenceId", "userId", "updatedAt")
    SELECT ${seededRef("user-stats", email)}, u.id, (now() AT TIME ZONE 'UTC') FROM u
    ON CONFLICT ("userId") DO NOTHING`);
  const row = await readUser(db, email);
  if (!row) throw new SeedGuardError(`could not create the seed user ${p.name}`);
  // P10 username (unique by lower-case key): the board name when nobody holds it.
  await db.$executeRaw(Prisma.sql`
    UPDATE users SET username = ${p.name}, "usernameKey" = ${p.name.toLowerCase()}
     WHERE id = ${row.id} AND username IS NULL
       AND NOT EXISTS (SELECT 1 FROM users o WHERE o."usernameKey" = ${p.name.toLowerCase()})`);
  await db.$executeRaw(await billingSql(row.id, email, opts.billing, opts.now));
  if (opts.admin) await db.$executeRaw(Prisma.sql`UPDATE users SET role = 'ADMIN' WHERE id = ${row.id} AND role <> 'ADMIN'`);
  await ensureBlitzRow(db, row.id, p.rating);
  return { id: row.id, ref: row.ref, name: row.name, initials: p.initials, rating: p.rating };
}

/** A BLITZ player_ratings row when the player has none (the P9 dev seed's "history" upsert; no product writer). */
async function ensureBlitzRow(db: Db, userId: bigint, rating: number): Promise<void> {
  await db.$executeRaw(Prisma.sql`
    INSERT INTO player_ratings ("userId", pool, rating, rd, volatility, games, peak, "peakAt", "seededFrom", "seedRating", "seedRd", "updatedAt")
    VALUES (${userId}, 'BLITZ'::"TimeClass", ${rating}, 70, 0.06, 40, ${rating + 18},
            (now() AT TIME ZONE 'UTC') - interval '45 days', 'default', 1500, 350, (now() AT TIME ZONE 'UTC') - interval '30 days')
    ON CONFLICT ("userId", pool) DO NOTHING`);
}

async function blitzRating(db: Db, userId: bigint): Promise<number> {
  const rows = await db.$queryRaw<{ r: number }[]>(Prisma.sql`SELECT rating AS r FROM player_ratings WHERE "userId" = ${userId} AND pool = 'BLITZ'`);
  return Math.round(rows[0]?.r ?? 1500);
}

interface CataloguePosition {
  key: CatalogueKey;
  id: bigint | null;
  fen: string;
  legend: boolean;
  pgn: string | null;
  white: string | null;
  black: string | null;
  whiteId: bigint | null;
  blackId: bigint | null;
  year: number | null;
}

/** The catalogue rows by slug (P8's content seed); the board FEN when a row is missing (the snapshot is what plays). */
async function readCatalogue(db: Db): Promise<Record<CatalogueKey, CataloguePosition>> {
  const slugs = Object.values(CATALOGUE).map((c) => c.slug);
  const rows = await db.$queryRaw<{ slug: string; id: bigint; fen: string; pgn: string | null; white: string | null; black: string | null;
    wid: bigint | null; bid: bigint | null; year: number | null }[]>(Prisma.sql`
    SELECT slug, id, fen, pgn, "whitePlayerName" AS white, "blackPlayerName" AS black, "whitePlayerId" AS wid,
           "blackPlayerId" AS bid, year
      FROM chess_positions WHERE slug = ANY(${slugs}::text[]) AND status = 'PUBLISHED'`);
  const out = {} as Record<CatalogueKey, CataloguePosition>;
  for (const key of Object.keys(CATALOGUE) as CatalogueKey[]) {
    const c = CATALOGUE[key];
    const r = rows.find((x) => x.slug === c.slug);
    out[key] = r
      ? { key, id: r.id, fen: r.fen, legend: r.wid !== null || r.bid !== null, pgn: r.pgn, white: r.white, black: r.black, whiteId: r.wid, blackId: r.bid, year: r.year }
      : { key, id: null, fen: c.fen, legend: false, pgn: null, white: null, black: null, whiteId: null, blackId: null, year: null };
  }
  return out;
}

interface ResolvedPosition {
  order: number;
  chessPositionId: bigint | null;
  fen: string;
  label: string;
  note: string | null;
  legend: boolean;
}

function resolvePositions(spec: TournamentSpec, cat: Record<CatalogueKey, CataloguePosition>): ResolvedPosition[] {
  return spec.positions.map((p, order) => {
    if ("catalogue" in p) {
      const c = cat[p.catalogue];
      return { order, chessPositionId: c.id, fen: c.fen, label: CATALOGUE[p.catalogue].label, note: CATALOGUE[p.catalogue].note, legend: c.legend };
    }
    const m = FISCHER_MOMENTS[p.fischerMoment]!;
    const byrne = cat.byrne;
    const fen = fenAfter(BYRNE_FISCHER_SANS, m.ply);
    const isCatalogue = byrne.id !== null && fen === byrne.fen;
    return {
      order,
      chessPositionId: isCatalogue ? byrne.id : null,
      fen,
      label: `Byrne vs Fischer, New York 1956 (move ${m.move})`,
      note: `Black to move after ${m.move}.${BYRNE_FISCHER_SANS[m.ply - 1]}.`,
      legend: isCatalogue && byrne.legend,
    };
  });
}

// ── One tournament ───────────────────────────────────────────────────────────────────────────────────────────────

interface Ctx {
  db: Db;
  dom: TournamentDomain;
  ratings: RatingModules;
  now: Date;
  users: Map<string, SeedUser>;
  admin: SeedUser;
  cat: Record<CatalogueKey, CataloguePosition>;
  log: (line: string) => void;
}

const MIN = 60_000;
const minutes = (now: Date, m: number) => new Date(now.getTime() + m * MIN);

export interface TournamentTimes {
  scheduledStartAt: Date;
  lobbyOpensAt: Date;
  startedAt: Date | null;
  endsAt: Date | null;
  lateJoinUntil: Date;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Lifecycle times (DOM §8.7 helpers): lobby = start − 60 min; late join = end − 10 min; ADM-8b's create shape. */
export function timesOf(spec: TournamentSpec, now: Date, dom: Pick<TournamentDomain, "lobbyOpensAtFor" | "lateJoinUntilFor" | "endsAtFor">): TournamentTimes {
  const start = minutes(now, spec.startMin);
  const lobbyOpensAt = dom.lobbyOpensAtFor(start);
  const createdAt = new Date(Math.min(lobbyOpensAt.getTime() - 2 * 24 * 60 * MIN, now.getTime() - 3 * 24 * 60 * MIN));
  if (spec.status === "LOBBY" || spec.status === "CANCELLED") {
    const endsAt = dom.endsAtFor(start, spec.durationMinutes);
    const cancelledAt = spec.status === "CANCELLED" ? minutes(start, 10 * (spec.startDelays ?? 0)) : null;
    return { scheduledStartAt: start, lobbyOpensAt, startedAt: null, endsAt: null, lateJoinUntil: dom.lateJoinUntilFor(endsAt), completedAt: null,
      createdAt, updatedAt: cancelledAt ?? createdAt };
  }
  const endsAt = spec.endMin !== undefined ? minutes(now, spec.endMin) : dom.endsAtFor(start, spec.durationMinutes);
  const completedAt = spec.status === "COMPLETED" ? new Date(endsAt.getTime() + 2 * MIN) : null;
  return { scheduledStartAt: start, lobbyOpensAt, startedAt: start, endsAt, lateJoinUntil: dom.lateJoinUntilFor(endsAt), completedAt,
    createdAt, updatedAt: completedAt ?? now };
}

function who(ctx: Ctx, name: string): SeedUser {
  const u = ctx.users.get(name);
  if (!u) throw new SeedGuardError(`unknown seed player ${name}`);
  return u;
}

/** The present/partial state of a seeded tournament (by its deterministic ref and slug). */
async function tournamentState(db: Db, ref: string, slug: string): Promise<{ id: bigint; participantCount: number; finalizedAt: Date | null; status: string } | null> {
  const rows = await db.$queryRaw<{ id: bigint; participantCount: number; finalizedAt: Date | null; status: string }[]>(Prisma.sql`
    SELECT id, "participantCount", "finalizedAt", status::text AS status FROM tournaments WHERE "referenceId" = ${ref} OR slug = ${slug}`);
  return rows[0] ?? null;
}

/** A free slug: `slugFor(name, ref, attempt)` with attempt + 1 while another tournament holds it (ADM-8b's retry). */
async function freeSlug(db: Db, dom: TournamentDomain, name: string, ref: string): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const slug = dom.slugFor(name, ref, attempt);
    const taken = await db.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM tournaments WHERE slug = ${slug} AND "referenceId" <> ${ref}`);
    if ((taken[0]?.n ?? 0) === 0) return slug;
  }
  throw new SeedGuardError(`no free slug for ${name}`);
}

async function freeInviteCode(db: Db, dom: TournamentDomain): Promise<string> {
  for (let i = 0; i < 10; i++) {
    const code = dom.newInviteCode();
    const taken = await db.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM tournaments WHERE "inviteCode" = ${code}`);
    if ((taken[0]?.n ?? 0) === 0) return code;
  }
  throw new SeedGuardError("no free invite code after 10 draws");
}

interface EntrantRow {
  user: SeedUser;
  joinOrder: number;
  joinedAt: Date;
  ratingAtJoin: number;
  totals: Totals;
  whiteCount: number;
  blackCount: number;
  lastOpponentId: bigint | null;
}

/** The result counts the member's games impose on each opponent (a member win is the opponent's loss). */
export function opponentNeeds(games: readonly MemberGame[]): Map<string, { w: number; d: number; l: number }> {
  const need = new Map<string, { w: number; d: number; l: number }>();
  for (const g of games) {
    const n = need.get(g.opponent) ?? { w: 0, d: 0, l: 0 };
    if (g.outcome === "win") n.l++;
    else if (g.outcome === "loss") n.w++;
    else n.d++;
    need.set(g.opponent, n);
  }
  return need;
}

/** A row-only participant's totals: the fold of the sequence `findSequence` picks for its target. */
export function syntheticTotals(
  dom: Pick<TournamentDomain, "scoreSequence" | "DEFAULT_SCORING" | "EMPTY_TOTALS">,
  target: TotalsTarget | undefined,
  need: { w: number; d: number; l: number } | undefined,
  salt: string,
): Totals {
  if (!target) return { ...dom.EMPTY_TOTALS };
  const seq = findSequence(target, dom, need, salt);
  if (!seq) throw new SeedGuardError(`no result sequence gives ${JSON.stringify(target)} with ${JSON.stringify(need ?? {})} (${salt})`);
  return dom.scoreSequence(seq.map((outcome) => ({ outcome, plyCount: SYNTHETIC_PLY })), dom.DEFAULT_SCORING).totals;
}

async function writeTournament(ctx: Ctx, spec: TournamentSpec): Promise<{ id: bigint; slug: string; action: "written" | "present" }> {
  const { db, dom, now } = ctx;
  const ref = tournamentRef(spec.key);
  const slug = await freeSlug(db, dom, spec.name, ref);
  const state = await tournamentState(db, ref, slug);
  const expectedFinal = spec.status === "COMPLETED";
  if (state) {
    const complete = state.participantCount === spec.entrants.length && state.status === spec.status && (!expectedFinal || state.finalizedAt !== null);
    if (!complete) throw new SeedGuardError(`${slug} is only partly seeded (an earlier run stopped); run with --reset`);
    return { id: state.id, slug, action: "present" };
  }
  const times = timesOf(spec, now, dom);
  const positions = resolvePositions(spec, ctx.cat);
  const clock = dom.TOURNAMENT_CLOCKS[spec.clock]!;
  const inviteCode = await freeInviteCode(db, dom);
  const host = spec.host ? who(ctx, spec.host) : null;
  const mode = positions.every((p) => p.legend) ? "LEGEND" : "FREE";
  const gameBacked = spec.memberGames && spec.memberGames.length > 0;
  // A tournament whose games are played here is written ACTIVE (the scoring clause scores only ACTIVE arenas) and
  // finalized after its games.
  const initialStatus = gameBacked ? "ACTIVE" : spec.status;

  const entrants: EntrantRow[] = [];
  const needs = opponentNeeds(spec.memberGames ?? []);
  for (const [i, en] of spec.entrants.entries()) {
    const user = who(ctx, en.who);
    const joinedAt = en.lateMin !== undefined && times.startedAt
      ? minutes(times.startedAt, en.lateMin)
      : new Date(Math.max(times.createdAt.getTime() + MIN, Math.min(times.scheduledStartAt.getTime(), now.getTime()) - (spec.entrants.length - i) * 2 * MIN));
    const isMember = en.who === MEMBER;
    const totals = isMember ? { ...dom.EMPTY_TOTALS } : syntheticTotals(dom, en.totals, needs.get(en.who), `${spec.key}:${en.who}`);
    entrants.push({
      user,
      joinOrder: i + 1,
      joinedAt,
      ratingAtJoin: await blitzRating(db, user.id),
      totals,
      whiteCount: Math.ceil(totals.gamesPlayed / 2),
      blackCount: Math.floor(totals.gamesPlayed / 2),
      lastOpponentId: null,
    });
  }
  // Where games are played here, every row starts empty (the scoring clause reads each side's streak and fire from
  // its row) and gets its row-only totals after the games.
  const insertTotals = (en: EntrantRow): Totals => (gameBacked ? { ...dom.EMPTY_TOTALS } : en.totals);

  const id = await db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      INSERT INTO tournaments ("referenceId", name, description, mode, status, "maxParticipants", "initialTimeSeconds",
                               "incrementSeconds", "durationMinutes", "chessPositionId", "createdByUserId", "scheduledStartAt",
                               "startedAt", "endsAt", "completedAt", "createdAt", "updatedAt", slug, "inviteCode", visibility,
                               "hostUserId", "lobbyOpensAt", "lateJoinUntil", "participantCount", "joinSeq", "cancelledReason",
                               "startDelays")
      VALUES (${ref}, ${spec.name}, ${spec.description}, ${mode}::"TournamentMode", ${initialStatus}::"TournamentStatus",
              ${spec.maxParticipants}, ${clock.initialSeconds}, ${clock.incrementSeconds}, ${spec.durationMinutes},
              ${positions[0]!.chessPositionId}::bigint, ${ctx.admin.id}, ${ts(times.scheduledStartAt)}, ${ts(times.startedAt)},
              ${ts(times.endsAt)}, ${ts(gameBacked ? null : times.completedAt)}, ${ts(times.createdAt)}, ${ts(times.updatedAt)},
              ${slug}, ${inviteCode}, ${spec.visibility}::"TournamentVisibility", ${host?.id ?? null}::bigint,
              ${ts(times.lobbyOpensAt)}, ${ts(times.lateJoinUntil)}, ${entrants.length}, ${entrants.length},
              ${spec.cancelledReason ?? null}, ${spec.startDelays ?? 0})
      RETURNING id`);
    const tid = rows[0]!.id;
    for (const p of positions) {
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO tournament_positions ("tournamentId", "order", "chessPositionId", fen, label, note)
        VALUES (${tid}, ${p.order}, ${p.chessPositionId}::bigint, ${p.fen}, ${p.label}, ${p.note})`);
    }
    for (const en of entrants) {
      const tot = insertTotals(en);
      const points = tot.wins + tot.draws / 2;
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO tournament_participants ("referenceId", "tournamentId", "userId", points, wins, losses, draws, "gamesPlayed",
                                             "joinedAt", "updatedAt", "displayName", score, streak, fire, "ratingAtJoin",
                                             "whiteCount", "blackCount", "joinOrder")
        VALUES (${seededRef("tournament-participant", `${ref}:${en.user.ref}`)}, ${tid}, ${en.user.id}, ${points}, ${tot.wins},
                ${tot.losses}, ${tot.draws}, ${tot.gamesPlayed}, ${ts(en.joinedAt)}, ${ts(en.joinedAt)}, ${en.user.name.slice(0, 40)},
                ${tot.score}, ${tot.streak}, ${tot.fire}, ${en.ratingAtJoin}, ${gameBacked ? 0 : en.whiteCount},
                ${gameBacked ? 0 : en.blackCount}, ${en.joinOrder})`);
    }
    return tid;
  });

  if (gameBacked) {
    const member = entrants.find((x) => x.user === who(ctx, MEMBER))!;
    await playMemberGames(ctx, spec, id, positions[0]!, member, entrants, times);
  }
  if (spec.liveGames) await writeLiveGames(ctx, spec, id, positions[0]!, entrants);
  if (spec.status === "COMPLETED") await finalize(ctx, spec, id, slug, times);
  // standingsVersion: one step per scored game (the clause's +1 per finish), as a live arena would have it.
  await db.$executeRaw(Prisma.sql`
    UPDATE tournaments t SET "standingsVersion" = GREATEST(t."standingsVersion",
           (SELECT COALESCE(sum("gamesPlayed"), 0) / 2 FROM tournament_participants p WHERE p."tournamentId" = t.id)::int)
     WHERE t.id = ${id}`);
  return { id, slug, action: "written" };
}

/**
 * The member persona's games: P2's createLiveGame + the socket's finish (with P9's rating values), one after the
 * other inside the arena's hour. Scoring: P12-D's clause when it is in the finish statement (checked against DOM
 * `applyResult`), else DOM `applyResult` written by the seed.
 */
async function playMemberGames(ctx: Ctx, spec: TournamentSpec, tid: bigint, pos: ResolvedPosition, member: EntrantRow,
  entrants: EntrantRow[], times: TournamentTimes): Promise<void> {
  const { db, dom } = ctx;
  const clock = dom.TOURNAMENT_CLOCKS[spec.clock]!;
  const pool = dom.ratingPoolFor(clock);
  const running = new Map<bigint, Totals>();
  const totalsOf = (uid: bigint) => running.get(uid) ?? { ...dom.EMPTY_TOTALS };
  let clockAt = minutes(times.startedAt!, 1).getTime();
  let clauseRan: boolean | null = null;
  const colorCounts = new Map<bigint, { w: number; b: number; last: bigint | null }>();
  for (const [i, mg] of (spec.memberGames ?? []).entries()) {
    const opp = entrants.find((x) => x.user.name === mg.opponent);
    if (!opp) throw new SeedGuardError(`${spec.key}: ${mg.opponent} is not an entrant`);
    const memberWhite = i % 2 === 0;
    const white = memberWhite ? member.user : opp.user;
    const black = memberWhite ? opp.user : member.user;
    const winnerSide: "w" | "b" | null = mg.outcome === "draw" ? null : (mg.outcome === "win") === memberWhite ? "w" : "b";
    const game = playGame({
      fen: pos.fen,
      outcome: winnerSide ? { winner: winnerSide } : { draw: true },
      seed: `${spec.key}:${i}`,
      // 24–53 plies before a resignation is possible, so the games do not all end at the same move.
      minPly: mg.minPly ?? 24 + Math.floor(rngFrom(`${spec.key}:length:${i}`)() * 30),
      initialSeconds: clock.initialSeconds,
      incrementSeconds: clock.incrementSeconds,
    });
    const startAt = new Date(clockAt);
    const studyMs = 30_000;
    const endedAt = new Date(startAt.getTime() + studyMs + game.playedMs);
    clockAt = endedAt.getTime() + 40_000;
    if (spec.status === "ACTIVE" && endedAt.getTime() > ctx.now.getTime()) throw new SeedGuardError(`${spec.key}: game ${i + 1} would end in the future`);

    // P9: both sides' pool ratings as the session load reads them, the start inflation, the GAME preset update.
    const ratingRows = await db.$queryRaw<{ userId: bigint; rating: number; rd: number; volatility: number; games: number; peak: number | null;
      peakAt: Date | null; seededFrom: string | null; seedRating: number | null; seedRd: number | null; updatedAt: Date }[]>(Prisma.sql`
      SELECT "userId", rating, rd, volatility, games, peak, ("peakAt" AT TIME ZONE 'UTC') AS "peakAt", "seededFrom", "seedRating", "seedRd",
             ("updatedAt" AT TIME ZONE 'UTC') AS "updatedAt"
        FROM player_ratings WHERE pool = ${pool}::"TimeClass" AND "userId" IN (${white.id}, ${black.id})`);
    const valueOf = (uid: bigint) => {
      const r = ratingRows.find((x) => x.userId === uid);
      return r ? ctx.ratings.ratingOfRow(r) : ctx.ratings.defaultRating();
    };
    const wSide = ctx.ratings.ratedSideOf(white.id, white.ref, valueOf(white.id), startAt.getTime());
    const bSide = ctx.ratings.ratedSideOf(black.id, black.ref, valueOf(black.id), startAt.getTime());
    const session = ctx.ratings.sessionRatingOf({ pool, startFen: pos.fen, startAt: startAt.getTime(), w: wSide, b: bSide });
    const plan = ctx.ratings.finishPlanOf(session, winnerSide, endedAt);

    const created = await createLiveGame(db, {
      mode: "TOURNAMENT",
      creatorId: white.id,
      white: { userId: white.id, name: white.name, rating: Math.round(plan.updates.w.before) },
      black: { userId: black.id, name: black.name, rating: Math.round(plan.updates.b.before) },
      startingFen: pos.fen,
      initialTimeSeconds: clock.initialSeconds,
      incrementSeconds: clock.incrementSeconds,
      status: "IN_PROGRESS",
      rated: true,
      tournamentId: tid,
      chessPositionId: pos.chessPositionId,
      // The slot, as INT-10 stores it (P12-C2's createLiveGame input).
      tournamentPositionOrder: pos.order,
      expiresAt: new Date(startAt.getTime() + 2 * 60 * MIN),
      now: startAt,
    });
    const pgn = buildPgn({
      ref: created.ref,
      mode: "TOURNAMENT",
      date: startAt.getTime(),
      white: white.name,
      black: black.name,
      startFen: pos.fen,
      moves: game.uci,
      clocksMs: game.clocksMs,
      result: { winner: game.winner, method: game.method },
      tc: { initialMs: clock.initialSeconds * 1000, incrementMs: clock.incrementSeconds * 1000 },
      whiteElo: Math.round(plan.updates.w.before),
      blackElo: Math.round(plan.updates.b.before),
    });
    const before = { member: totalsOf(member.user.id), opp: totalsOf(opp.user.id) };
    const out = await finishGame(db, {
      gameId: created.id,
      moves: game.uci.join(" "),
      clocksMs: game.clocksMs,
      plyCount: game.uci.length,
      fen: game.finalFen,
      whiteTimeMs: game.whiteTimeMs,
      blackTimeMs: game.blackTimeMs,
      method: game.method,
      winner: game.winner,
      pgn,
      endedAt,
      ratings: plan.input,
    });
    if (!out.finished) throw new SeedGuardError(`${spec.key}: game ${created.ref} did not finish`);

    // The expected awards (DOM applyResult, the clause's reference function), per side.
    const oppOutcome: Outcome = mg.outcome === "win" ? "loss" : mg.outcome === "loss" ? "win" : "draw";
    const m = dom.applyResult(before.member, mg.outcome, game.uci.length, dom.DEFAULT_SCORING);
    const o = dom.applyResult(before.opp, oppOutcome, game.uci.length, dom.DEFAULT_SCORING);
    running.set(member.user.id, m.totals);
    running.set(opp.user.id, o.totals);
    const award = new Map<bigint, { points: number; fire: boolean }>([
      [member.user.id, { points: m.scored.points, fire: before.member.fire }],
      [opp.user.id, { points: o.scored.points, fire: before.opp.fire }],
    ]);
    const gp = await db.$queryRaw<{ userId: bigint; tp: number | null; tf: boolean }[]>(Prisma.sql`
      SELECT "userId", "tournamentPoints" AS tp, "tournamentFire" AS tf FROM game_players WHERE "gameId" = ${created.id}`);
    const scored = gp.every((r) => r.tp !== null);
    if (clauseRan === null) clauseRan = scored;
    else if (clauseRan !== scored) throw new SeedGuardError(`${spec.key}: the scoring clause ran for some games only`);
    if (scored) {
      for (const r of gp) {
        const want = award.get(r.userId)!;
        if (r.tp !== want.points || r.tf !== want.fire) {
          throw new SeedGuardError(`${spec.key}: the scoring clause wrote ${r.tp}/${r.tf} for ${created.ref}, DOM applyResult gives ${want.points}/${want.fire}`);
        }
      }
    } else {
      for (const [uid, a] of award) {
        await db.$executeRaw(Prisma.sql`
          UPDATE game_players SET "tournamentPoints" = ${a.points}, "tournamentFire" = ${a.fire}
           WHERE "gameId" = ${created.id} AND "userId" = ${uid}`);
      }
    }
    for (const [uid, color, oppId] of [[white.id, "w", black.id], [black.id, "b", white.id]] as const) {
      const c = colorCounts.get(uid) ?? { w: 0, b: 0, last: null };
      if (color === "w") c.w++;
      else c.b++;
      c.last = oppId;
      colorCounts.set(uid, c);
    }
    ctx.log(`    ${spec.key} game ${i + 1}: ${white.name}–${black.name} ${game.method} ${game.winner ?? "draw"} (${game.uci.length} plies)`);
  }

  // The member's participant row: from the clause (checked) or from DOM applyResult (written). The opponents keep
  // their row-only totals (written at insert), with their colour counts at least what the games here imply.
  const want = totalsOf(member.user.id);
  const mc = colorCounts.get(member.user.id)!;
  const rows = await db.$queryRaw<{ score: number; streak: number; fire: boolean; gamesPlayed: number; wins: number; draws: number; losses: number }[]>(Prisma.sql`
    SELECT score, streak, fire, "gamesPlayed", wins, draws, losses FROM tournament_participants
     WHERE "tournamentId" = ${tid} AND "userId" = ${member.user.id}`);
  const got = rows[0]!;
  if (clauseRan) {
    if (got.score !== want.score || got.streak !== want.streak || got.fire !== want.fire || got.gamesPlayed !== want.gamesPlayed) {
      throw new SeedGuardError(`${spec.key}: the member's row after the clause (${JSON.stringify(got)}) differs from DOM applyResult (${JSON.stringify(want)})`);
    }
  }
  await db.$executeRaw(Prisma.sql`
    UPDATE tournament_participants
       SET score = ${want.score}, streak = ${want.streak}, fire = ${want.fire}, "gamesPlayed" = ${want.gamesPlayed},
           wins = ${want.wins}, draws = ${want.draws}, losses = ${want.losses}, points = ${want.wins + want.draws / 2},
           "whiteCount" = ${mc.w}, "blackCount" = ${mc.b}, "lastOpponentId" = ${mc.last}
     WHERE "tournamentId" = ${tid} AND "userId" = ${member.user.id}`);
  // Everyone else: their row-only totals (the finish changed the opponents' rows: legacy columns or the clause).
  for (const en of entrants) {
    if (en === member) continue;
    const c = colorCounts.get(en.user.id) ?? { w: 0, b: 0, last: null };
    const tot = en.totals;
    await db.$executeRaw(Prisma.sql`
      UPDATE tournament_participants
         SET score = ${tot.score}, streak = ${tot.streak}, fire = ${tot.fire}, "gamesPlayed" = ${tot.gamesPlayed},
             wins = ${tot.wins}, draws = ${tot.draws}, losses = ${tot.losses}, points = ${tot.wins + tot.draws / 2},
             "whiteCount" = ${Math.max(c.w, en.whiteCount)}, "blackCount" = ${Math.max(c.b, en.blackCount)}, "lastOpponentId" = ${c.last}
       WHERE "tournamentId" = ${tid} AND "userId" = ${en.user.id}`);
  }
  ctx.log(`    ${spec.key}: member ${want.score} pts in ${want.gamesPlayed} games (${clauseRan ? "scored by the finish clause" : "scored by DOM applyResult"})`);
}

/** IN_PROGRESS games with a static checkpoint: the position after a few plies, the side to move's clock running. */
async function writeLiveGames(ctx: Ctx, spec: TournamentSpec, tid: bigint, pos: ResolvedPosition, entrants: EntrantRow[]): Promise<void> {
  const { db, dom, now } = ctx;
  const clock = dom.TOURNAMENT_CLOCKS[spec.clock]!;
  for (const [i, [wName, bName, plies]] of (spec.liveGames ?? []).entries()) {
    const white = who(ctx, wName);
    const black = who(ctx, bName);
    const opening = playOpening(pos.fen, plies, `${spec.key}:live:${i}`);
    const rng = rngFrom(`${spec.key}:live-clock:${i}`);
    const startTurn = new Chess(pos.fen).turn();
    const clocks = clocksFor(opening.uci.length, startTurn, clock.initialSeconds, clock.incrementSeconds, rng);
    const lastMoveAt = new Date(now.getTime() - 2_000 - Math.round(rng() * 8_000));
    const startAt = new Date(lastMoveAt.getTime() - 30_000 - clocks.playedMs);
    const wEntry = entrants.find((x) => x.user.id === white.id)!;
    const bEntry = entrants.find((x) => x.user.id === black.id)!;
    const created = await createLiveGame(db, {
      mode: "TOURNAMENT",
      creatorId: white.id,
      white: { userId: white.id, name: white.name, rating: wEntry.ratingAtJoin },
      black: { userId: black.id, name: black.name, rating: bEntry.ratingAtJoin },
      startingFen: pos.fen,
      initialTimeSeconds: clock.initialSeconds,
      incrementSeconds: clock.incrementSeconds,
      status: "IN_PROGRESS",
      rated: true,
      tournamentId: tid,
      chessPositionId: pos.chessPositionId,
      tournamentPositionOrder: pos.order,
      expiresAt: new Date(now.getTime() + 2 * 60 * MIN),
      now: startAt,
    });
    const toMove = new Chess(opening.finalFen).turn();
    await checkpointGame(db, {
      gameId: created.id,
      moves: opening.uci.join(" "),
      clocksMs: clocks.clocksMs,
      plyCount: opening.uci.length,
      fen: opening.finalFen,
      whiteTimeMs: clocks.whiteTimeMs,
      blackTimeMs: clocks.blackTimeMs,
      clockRunning: toMove,
      phase: "PLAYING",
      phaseEndsAt: null,
      lastMoveAt,
    });
    await db.$executeRaw(Prisma.sql`
      UPDATE tournament_participants SET "lastOpponentId" = CASE "userId" WHEN ${white.id} THEN ${black.id} ELSE ${white.id} END
       WHERE "tournamentId" = ${tid} AND "userId" IN (${white.id}, ${black.id})`);
  }
  ctx.log(`    ${spec.key}: ${spec.liveGames?.length ?? 0} live games (static checkpoints)`);
}

/** INT-11b's effect: COMPLETED, finalRank by the D12-13 order, FinalStandingsV1 frozen at finalizedAt. */
async function finalize(ctx: Ctx, spec: TournamentSpec, tid: bigint, slug: string, times: TournamentTimes): Promise<void> {
  const { db, dom } = ctx;
  const rows = await db.$queryRaw<{ id: bigint; userId: bigint | null; ref: string | null; username: string | null; displayName: string | null;
    name: string | null; score: number; gamesPlayed: number; joinOrder: number | null; wins: number; draws: number; losses: number; fire: boolean;
    ratingAtJoin: number | null }[]>(Prisma.sql`
    SELECT p.id, p."userId", u."referenceId" AS ref, u.username, p."displayName", u.name, p.score, p."gamesPlayed", p."joinOrder",
           p.wins, p.draws, p.losses, p.fire, p."ratingAtJoin"
      FROM tournament_participants p LEFT JOIN users u ON u.id = p."userId"
     WHERE p."tournamentId" = ${tid} AND p."withdrawnAt" IS NULL`);
  const ranked = dom.rankStandings(rows);
  const finalizedAt = times.completedAt!;
  const initialsByName = new Map([...ctx.users.values()].map((u) => [u.name, u.initials]));
  const standings = buildFinalStandings({
    v: 1,
    frozenAt: finalizedAt.toISOString(),
    rows: ranked.slice(0, 256).map((r): FinalStandingsRowV1 => {
      const displayName = (r.displayName ?? r.name ?? dom.DELETED_PLAYER_NAME).slice(0, 40);
      return {
        rank: r.rank,
        userRef: r.userId === null ? null : r.ref,
        username: r.userId !== null && r.username && /^[A-Za-z0-9_]{3,20}$/.test(r.username) ? r.username : null,
        displayName,
        initials: initialsByName.get(displayName) ?? initialsOf(displayName),
        rating: r.ratingAtJoin,
        games: r.gamesPlayed,
        score: r.score,
        w: r.wins,
        d: r.draws,
        l: r.losses,
        fire: r.fire,
      };
    }),
  });
  await db.$transaction([
    ...ranked.map((r) => db.$executeRaw(Prisma.sql`UPDATE tournament_participants SET "finalRank" = ${r.rank} WHERE id = ${r.id}`)),
    db.$executeRaw(Prisma.sql`
      UPDATE tournaments SET status = 'COMPLETED', "completedAt" = ${ts(finalizedAt)}, "finalizedAt" = ${ts(finalizedAt)},
             "finalStandings" = ${JSON.stringify(standings)}::jsonb, "updatedAt" = ${ts(finalizedAt)}
       WHERE id = ${tid}`),
  ]);
  const me = ranked.find((r) => r.userId === who(ctx, MEMBER).id);
  ctx.log(`    ${spec.key}: finalized ${slug}, ${ranked.length} ranked${me ? `, member ${me.rank}${["st", "nd", "rd"][me.rank - 1] ?? "th"} with ${me.score} pts` : ""}`);
}

// ── Admin rows ───────────────────────────────────────────────────────────────────────────────────────────────────

async function writeDrafts(ctx: Ctx): Promise<number> {
  const { db, cat } = ctx;
  let written = 0;
  const fallback = [...DRAFT_FALLBACK_PLIES];
  const used = new Set<string>();
  for (const d of DRAFT_MOMENTS) {
    const c = cat[d.source];
    const parsed = c.pgn ? pgnMoves(c.pgn) : null;
    let fen: string;
    let title: string;
    let src: CataloguePosition = c;
    if (parsed && parsed.sans.length >= d.plies) {
      fen = fenAfter(parsed.sans, d.plies, parsed.startFen);
      title = `${shortName(c.white)} vs ${shortName(c.black)}, move ${fen.split(" ")[5]}`;
    } else {
      const ply = fallback.shift()!;
      src = cat.byrne;
      fen = fenAfter(BYRNE_FISCHER_SANS, ply);
      title = `Byrne vs Fischer, move ${fen.split(" ")[5]}`;
    }
    if (used.has(fen)) continue;
    used.add(fen);
    const side = fen.split(" ")[1] === "b" ? "b" : "w";
    const n = await db.$executeRaw(Prisma.sql`
      INSERT INTO chess_positions ("referenceId", fen, "sideToMove", "moveNumber", "whitePlayerName", "blackPlayerName",
                                   "whitePlayerId", "blackPlayerId", year, title, "sourceType", status, "isActive", "createdAt", "updatedAt")
      VALUES (${seededRef("draft-position", fen)}, ${fen}, ${side}, ${Number(fen.split(" ")[5])}, ${src.white}, ${src.black},
              ${src.whiteId}::bigint, ${src.blackId}::bigint, ${src.year}, ${title.slice(0, 80)}, 'manual', 'DRAFT', false,
              (now() AT TIME ZONE 'UTC'), (now() AT TIME ZONE 'UTC'))
      ON CONFLICT DO NOTHING`);
    written += n;
  }
  return written;
}

function shortName(full: string | null): string {
  if (!full) return "?";
  const parts = full.replace(/\./g, "").split(/\s+/).filter(Boolean);
  return parts[parts.length - 1] ?? full;
}

async function writeLegends(db: Db): Promise<number> {
  let n = 0;
  for (const l of P12_DEV_LEGENDS) {
    n += await db.$executeRaw(Prisma.sql`
      INSERT INTO legends ("referenceId", name, era, "eraKey", nationality, "birthYear", "deathYear", "peakRating", "shortDescription",
                           slug, "isActive", "isVisible", "createdAt", "updatedAt")
      VALUES (${seededRef("legend", l.slug)}, ${l.name}, ${l.era}, ${l.eraKey}, ${l.nationality}, ${l.birthYear}, ${l.deathYear},
              ${l.peakRating}, ${l.shortDescription}, ${l.slug}, true, false, (now() AT TIME ZONE 'UTC'), (now() AT TIME ZONE 'UTC'))
      ON CONFLICT DO NOTHING`);
  }
  return n;
}

async function writeAuditRows(ctx: Ctx, slugs: Map<string, string>): Promise<number> {
  const { db, now } = ctx;
  const ids = P12_DEV_AUDIT.map((a) => auditRequestId(a.n));
  const present = new Set((await db.$queryRaw<{ r: string }[]>(Prisma.sql`SELECT "requestId" AS r FROM audit_logs WHERE "requestId" = ANY(${ids}::text[])`)).map((x) => x.r));
  const userTargets = ["smothered_mo", "lucena_now", "philidor_pos", "grob_greta", "en_passant_pia"].map((n) => who(ctx, n).ref);
  let n = 0;
  for (const a of P12_DEV_AUDIT) {
    const requestId = auditRequestId(a.n);
    if (present.has(requestId)) continue;
    const slug = a.slugKey ? slugs.get(a.slugKey) : undefined;
    const spec = a.slugKey ? P12_DEV_TOURNAMENTS.find((x) => x.key === a.slugKey) : undefined;
    const meta = slug && spec ? { slug, name: spec.name, ...(a.entry.meta ?? {}) } : (a.entry.meta ?? {});
    const targetId = slug ?? (a.entry.targetType === "user" ? userTargets[a.n % userTargets.length]! : a.entry.targetType === "backfill" ? "usernames" : null);
    const { actor, ...entry } = a.entry;
    await writeAudit(db, {
      ...entry,
      targetType: a.slugKey ? "tournament" : (entry.targetType ?? null),
      targetId,
      meta,
      actorUserId: actor === "admin" ? ctx.admin.id : null,
      requestId,
      at: new Date(now.getTime() - a.minutesAgo * MIN),
    }, { strict: true });
    n++;
  }
  return n;
}

async function writeReports(ctx: Ctx, memberGameRef: string | null): Promise<number> {
  const { db, cat, now } = ctx;
  let n = 0;
  const positionRef = cat.kasparov.id === null ? null
    : (await db.$queryRaw<{ r: string }[]>(Prisma.sql`SELECT "referenceId" AS r FROM chess_positions WHERE id = ${cat.kasparov.id}`))[0]?.r ?? null;
  for (const r of P12_DEV_REPORTS) {
    const reporter = who(ctx, r.reporter);
    let targetRef: string | null;
    let reported: bigint | null = null;
    let fen: string | null = null;
    if (r.targetType === "POSITION") {
      targetRef = positionRef;
      fen = cat.kasparov.fen;
    } else if (r.targetType === "USER") {
      const u = who(ctx, "gm_wannabe");
      targetRef = u.ref;
      reported = u.id;
    } else {
      targetRef = memberGameRef;
      reported = who(ctx, "vera_b").id;
    }
    if (!targetRef) continue;
    n += await db.$executeRaw(Prisma.sql`
      INSERT INTO reports ("referenceId", "reporterId", "targetType", "targetRef", "reportedUserId", fen, reason, note, status, "createdAt")
      VALUES (${reportRef(r.key)}, ${reporter.id}, ${r.targetType}::"ReportTarget", ${targetRef}, ${reported}::bigint, ${fen},
              ${r.reason}::"ReportReason", ${r.note}, 'OPEN', ${ts(new Date(now.getTime() - r.minutesAgo * MIN))})
      ON CONFLICT DO NOTHING`);
  }
  return n;
}

// ── Reset, report ────────────────────────────────────────────────────────────────────────────────────────────────

async function resetSeed(db: Db, log: (line: string) => void): Promise<void> {
  const refs = P12_DEV_TOURNAMENTS.map((s) => tournamentRef(s.key));
  const games = await db.$queryRaw<{ ref: string }[]>(Prisma.sql`
    SELECT g."referenceId" AS ref FROM games g JOIN tournaments t ON t.id = g."tournamentId" WHERE t."referenceId" = ANY(${refs}::text[])`);
  const gameRefs = games.map((g) => g.ref);
  await db.$transaction([
    ...deleteGamesSql(gameRefs).map((s) => db.$executeRaw(s)),
    db.$executeRaw(Prisma.sql`DELETE FROM tournaments WHERE "referenceId" = ANY(${refs}::text[])`),
    db.$executeRaw(Prisma.sql`DELETE FROM audit_logs WHERE "requestId" = ANY(${P12_DEV_AUDIT.map((a) => auditRequestId(a.n))}::text[])`),
    db.$executeRaw(Prisma.sql`DELETE FROM reports WHERE "referenceId" = ANY(${P12_DEV_REPORTS.map((r) => reportRef(r.key))}::text[])`),
  ]);
  log(`  reset: ${refs.length} tournaments, ${gameRefs.length} games, the seed's audit rows and reports removed`);
}

export interface P12DevReport {
  tournaments: { key: string; slug: string; action: "written" | "present" }[];
  drafts: number;
  legends: number;
  audit: number;
  reports: number;
}

export interface P12DevOptions {
  apply: boolean;
  reset: boolean;
  memberEmail?: string;
  now?: Date;
  log?: (line: string) => void;
}

export async function seedP12Dev(db: Db, opts: P12DevOptions): Promise<P12DevReport | null> {
  const log = opts.log ?? ((l: string) => console.log(l));
  const now = opts.now ?? new Date();
  const users = await tripwire(db);
  log(`  users (not @test.invalid): ${users} (tripwire ${MAX_TARGET_USERS})`);
  if (opts.memberEmail && SHARED_LETTER_EMAIL.test(opts.memberEmail)) {
    throw new SeedGuardError("--member-email: the shared e2e letter users stay untouched (DM §13.6)");
  }
  if (opts.memberEmail && /^e2e-pool(1[7-9]|2[0-4])\+/i.test(opts.memberEmail)) {
    throw new SeedGuardError("--member-email: pool users 17-24 hold the staging seed");
  }
  const dom = await loadTournamentDomain();
  if (!opts.apply) {
    for (const s of P12_DEV_TOURNAMENTS) {
      const ref = tournamentRef(s.key);
      const st = await tournamentState(db, ref, dom.slugFor(s.name, ref));
      log(`  ${s.status.padEnd(9)} ${dom.slugFor(s.name, ref).padEnd(32)} ${st ? "present" : "missing"} · ${s.reaches}`);
    }
    log("  + 30 players, member/trial personas, a local admin, 12 DRAFT positions, 3 legends without portraits, 20 audit rows, 3 OPEN reports. Pass --apply.");
    return null;
  }
  if (opts.reset) await resetSeed(db, log);

  const map = new Map<string, SeedUser>();
  for (const p of P12_DEV_PLAYERS) map.set(p.name, await ensureSynthetic(db, p, { billing: "member", now }));
  if (opts.memberEmail) {
    const u = await readUser(db, opts.memberEmail);
    if (!u) throw new SeedGuardError(`--member-email: no users row for that address on this database`);
    await ensureBlitzRow(db, u.id, P12_DEV_PERSONAS.member.rating);
    map.set(MEMBER, { id: u.id, ref: u.ref, name: u.name, initials: initialsOf(u.name), rating: P12_DEV_PERSONAS.member.rating });
  } else {
    map.set(MEMBER, await ensureSynthetic(db, P12_DEV_PERSONAS.member, { billing: "member", now }));
  }
  map.set(TRIAL, await ensureSynthetic(db, P12_DEV_PERSONAS.trial, { billing: "trial5", now }));
  const admin = await ensureSynthetic(db, P12_DEV_PERSONAS.admin, { billing: "member", admin: true, now });
  log(`  users: 30 players, member=${map.get(MEMBER)!.name}, trial=${map.get(TRIAL)!.name}, admin=${admin.name} (role ADMIN, local only)`);

  const ctx: Ctx = { db, dom, ratings: await loadRatingModules(), now, users: map, admin, cat: await readCatalogue(db), log };
  const missing = (Object.keys(CATALOGUE) as CatalogueKey[]).filter((k) => ctx.cat[k].id === null);
  if (missing.length) log(`  catalogue rows missing (${missing.join(", ")}): their tournaments use the board FEN with no chessPositionId`);

  const report: P12DevReport = { tournaments: [], drafts: 0, legends: 0, audit: 0, reports: 0 };
  // The finished arenas first: the member's rated games then reach the Glicko-2 pool in time order.
  const order = [...P12_DEV_TOURNAMENTS].sort((a, b) => a.startMin - b.startMin);
  for (const spec of order) {
    const r = await writeTournament(ctx, spec);
    report.tournaments.push({ key: spec.key, slug: r.slug, action: r.action });
    log(`  ${r.action === "written" ? "wrote  " : "present"} ${r.slug}`);
  }
  report.drafts = await writeDrafts(ctx);
  report.legends = await writeLegends(db);
  report.audit = await writeAuditRows(ctx, new Map(report.tournaments.map((x) => [x.key, x.slug])));
  const lostTo = await db.$queryRaw<{ ref: string }[]>(Prisma.sql`
    SELECT g."referenceId" AS ref FROM games g JOIN tournaments t ON t.id = g."tournamentId"
      JOIN game_players gp ON gp."gameId" = g.id AND gp."userId" = ${map.get(MEMBER)!.id} AND gp.result = 'LOSS'
     WHERE t."referenceId" = ${tournamentRef("friday")} LIMIT 1`);
  report.reports = await writeReports(ctx, lostTo[0]?.ref ?? null);
  log(`  admin: ${report.drafts} DRAFT positions, ${report.legends} legends, ${report.audit} audit rows, ${report.reports} reports written (0 = already present)`);
  return report;
}

async function main(): Promise<void> {
  const { flags, values } = parseFlags(process.argv.slice(2), { booleans: ["--apply", "--reset"], values: ["--member-email"] });
  const target = resolveWriteTarget();
  if (target.kind !== "local") throw new SeedGuardError(`refusing ${target.host}: the P12 dev seed writes a local Postgres only`);
  for (const k of ["APP_ENV", "NEXT_PUBLIC_APP_ENV"]) {
    if ((process.env[k] ?? "").toLowerCase() === "production") throw new SeedGuardError(`refusing: ${k} is production`);
  }
  if (flags.has("--reset") && !flags.has("--apply")) throw new SeedGuardError("--reset needs --apply");
  console.log(`P12 dev seed → ${target.host} (${target.kind}, URL from ${target.origin})${flags.has("--apply") ? "" : " [dry run]"}`);
  const db = createPrismaClient({ datasourceUrl: target.url });
  try {
    await seedP12Dev(db, { apply: flags.has("--apply"), reset: flags.has("--reset"), memberEmail: values.get("--member-email") });
  } finally {
    await db.$disconnect();
  }
}

if (isEntryPoint(import.meta.url)) {
  main().then(
    () => process.exit(process.exitCode ?? 0),
    (err) => {
      reportFailure("p12-dev", err);
      process.exit(1);
    },
  );
}
