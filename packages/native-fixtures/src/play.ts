// Everything around a game except its review: the game record, new games, challenges, shared positions, practice from a
// position. Records go through the server's own `snapshotOf`.
import type { ChallengePublic, ChallengePlayerCard } from "@repo/contracts/http/challenges";
import type { CompleteResponse, GameDetailResponse } from "@repo/contracts/http/games";
import type { PracticeContextDTO } from "@repo/contracts/http/practice";
import { splitMoves } from "@repo/game-core/rules/chess";
import { headerLeft } from "@repo/game-core/rules/describe";
import { presetLabel, presetSeconds, type TcPreset } from "@repo/game-core/rules/timeClass";
import { snapshotOf, type DbOutcome, type GameRecord } from "@repo/game-core/snapshot";
import { POSITIONS, positionDetail, positionName } from "./catalog";
import { headerLeftOf, type LibGame } from "./library";
import { ME, PEOPLE, type Person } from "./people";
import { initials, SITE } from "./review";
import { codeOf, days, hours, isoAt, minutes, must, NOW_MS, refOf } from "./util";

const OUTCOME = (g: LibGame): DbOutcome => (g.result === "draw" ? "DRAW" : (g.result === "win") === (g.you === "w") ? "WHITE" : "BLACK");
const MODE = { online: "ONLINE", friend: "FRIEND", bot: "BOT", legend_bot: "BOT", tournament: "TOURNAMENT", imported: "ONLINE" } as const;
const avatarOf = (p: Person): string | null => p.avatar;

/** `GET /api/games/{ref}` for a finished game of the library. */
export function gameDetail(g: LibGame): GameDetailResponse {
  const endedAt = Date.parse(g.playedAt);
  const you = { ref: ME.ref, name: ME.username, avatarUrl: avatarOf(ME), rating: g.yourRating };
  const opp = g.opponent.person ? { ref: g.opponent.person.ref, name: g.opponent.person.username, avatarUrl: avatarOf(g.opponent.person), rating: g.opponent.rating } : null;
  const clocks = g.timed ? g.pool.clocks.slice(0, g.pool.moves.length) : [];
  const last = (side: 0 | 1): number | null => {
    if (!g.timed) return null;
    const first = g.pool.startPly % 2;
    const mine = clocks.filter((_, i) => (first + i) % 2 === side);
    return mine.at(-1) ?? g.pool.initialSec * 1000;
  };
  const pos = g.legend ? must(POSITIONS.find((p) => p.slug === must(g.legend).slug)) : null;
  const record: GameRecord = {
    referenceId: g.ref,
    status: "COMPLETED",
    mode: MODE[g.mode],
    rated: g.rated,
    timeClass: g.timeClass.toUpperCase() as "BLITZ",
    startingFen: g.pool.startFen,
    startPly: g.pool.startPly,
    studySeconds: g.legend && !g.opponent.botElo ? 30 : 0,
    moves: g.pool.moves.join(" "),
    moveClocksMs: clocks,
    fen: null,
    initialTimeSeconds: g.timed ? g.pool.initialSec : null,
    incrementSeconds: g.timed ? g.pool.incSec : null,
    whiteTimeMs: last(0),
    blackTimeMs: last(1),
    clockRunning: null,
    phase: "ENDED",
    phaseEndsAt: null,
    lastMoveAt: endedAt,
    endMethod: g.method.toUpperCase() as "CHECKMATE",
    outcome: OUTCOME(g),
    completedAt: endedAt,
    updatedAt: endedAt,
    botElo: g.opponent.botElo,
    creatorSide: g.mode === "friend" ? "w" : null,
    meta: {
      header: headerLeftOf(g),
      ...(pos && g.legend ? { prefixSan: splitPrefix(pos.slug), prefixStartMoveNo: 1, position: { name: positionName(pos.slug), event: pos.event, year: pos.year, afterLabel: afterLabel(pos.slug), legendSide: pos.heroSide } } : {}),
      source: g.mode === "online" ? "queue" : g.mode === "friend" ? "challenge" : null,
    },
    white: g.you === "w" ? you : opp,
    black: g.you === "b" ? you : opp,
    whiteName: g.you === "w" ? null : g.opponent.name,
    blackName: g.you === "b" ? null : g.opponent.name,
  };
  const r = g.rating;
  const mine = r && { pool: r.pool, before: r.before, after: r.after, delta: r.after - r.before, provisional: r.provisional };
  const theirs = r && { pool: r.pool, before: r.opponentBefore, after: r.opponentAfter, delta: r.opponentAfter - r.opponentBefore, provisional: false };
  return {
    snapshot: snapshotOf(record, { role: "player", color: g.you }, NOW_MS) as GameDetailResponse["snapshot"],
    ratings: (mine && theirs ? (g.you === "w" ? { w: mine, b: theirs } : { w: theirs, b: mine }) : null) as GameDetailResponse["ratings"],
    pairCapped: false,
    positionSlug: g.legend?.slug ?? null,
  };
}
const splitPrefix = (slug: string): string[] => splitMoves(positionDetail(slug).prefixSans);

/** "after 9…b5": the move before a practice position (null when the score does not start at move 1). */
export function afterLabel(slug: string): string | null {
  const p = positionDetail(slug);
  const last = splitMoves(p.prefixSans).at(-1);
  return last ? `after ${Math.floor((p.startPly - 1) / 2) + 1}${p.startPly % 2 === 1 ? "." : "…"}${last}` : null;
}

// ── A new bot game ─────────────────────────────────────────────────────────────────────────────────────────────
export function newBotGame(name: string, slug: string | null, botElo: number, tc: [number, number] | null, you: "w" | "b"): GameDetailResponse["snapshot"] {
  const pos = slug ? must(POSITIONS.find((p) => p.slug === slug)) : null;
  const detail = slug ? positionDetail(slug) : null;
  const player = { ref: ME.ref, name: ME.username, avatarUrl: ME.avatar, rating: ME.rapid };
  const record: GameRecord = {
    referenceId: refOf(name),
    status: "IN_PROGRESS",
    mode: slug ? "LEGEND_BOT" : "BOT",
    rated: false,
    timeClass: tc ? "BLITZ" : "UNTIMED",
    startingFen: pos?.fen ?? null,
    startPly: detail?.startPly ?? 0,
    studySeconds: 0,
    moves: "",
    moveClocksMs: [],
    fen: pos?.fen ?? null,
    initialTimeSeconds: tc?.[0] ?? null,
    incrementSeconds: tc?.[1] ?? null,
    whiteTimeMs: tc ? tc[0] * 1000 : null,
    blackTimeMs: tc ? tc[0] * 1000 : null,
    clockRunning: null,
    phase: "PLAYING",
    phaseEndsAt: null,
    lastMoveAt: NOW_MS,
    endMethod: null,
    outcome: null,
    completedAt: null,
    updatedAt: NOW_MS,
    botElo,
    meta: detail && pos ? { header: headerLeft({ kind: "legend", white: detail.white, black: detail.black, year: detail.year ?? 0 }).slice(0, 160), prefixSan: splitMoves(detail.prefixSans), prefixStartMoveNo: 1, position: { name: positionName(pos.slug), event: pos.event, year: pos.year, afterLabel: afterLabel(pos.slug), legendSide: pos.heroSide } } : null,
    white: you === "w" ? player : null,
    black: you === "b" ? player : null,
  };
  const snapshot = snapshotOf(record, { role: "player", color: you }, NOW_MS) as GameDetailResponse["snapshot"];
  return detail && pos ? { ...snapshot, legend: legendOf(pos, detail), phase: "study", study: { endsAt: NOW_MS + 30_000, ready: { w: false, b: false } } } : snapshot;
}

/** The practice block of a new game against a legend: the first of its series, so it begins with the study. */
function legendOf(pos: (typeof POSITIONS)[number], detail: ReturnType<typeof positionDetail>): NonNullable<GameDetailResponse["snapshot"]["legend"]> {
  const short = (name: string): string => must(name.split(" ").at(-1));
  const heroIsWhite = pos.heroSide === "w";
  const hero = heroIsWhite ? detail.legendRefs.white : detail.legendRefs.black;
  const next = must(POSITIONS[(POSITIONS.indexOf(pos) + 1) % POSITIONS.length]);
  return {
    slug: pos.slug,
    heroName: short(heroIsWhite ? detail.white : detail.black),
    opponentName: short(heroIsWhite ? detail.black : detail.white),
    heroSide: pos.heroSide,
    heroLiving: hero?.living ?? false,
    legend: hero ? { slug: hero.slug, short: short(hero.name) } : null,
    seriesNo: 1,
    entry: "catalogue",
    next: { slug: next.slug, title: positionName(next.slug) },
  };
}

export const completed = (over: Partial<CompleteResponse> = {}): CompleteResponse => ({ status: "COMPLETED", outcome: "WHITE", method: "checkmate", analysis: { status: "queued", etaSec: 40 }, comparison: null, ...over });

// ── Challenges ─────────────────────────────────────────────────────────────────────────────────────────────────
const UPPER = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const challengeCode = (name: string): string => codeOf(`challenge:${name}`, UPPER);
const card = (p: Person, rating: number): ChallengePlayerCard => ({ ref: p.ref, username: p.username, displayName: p.name, initials: initials(p.username), avatarUrl: p.avatar, rating, provisional: false });

export function challengeTc(preset: TcPreset, group: ChallengePublic["tc"]["group"]): ChallengePublic["tc"] {
  return { preset, ...presetSeconds(preset), ...presetLabel(preset), group };
}

export function challenge(name: string, over: Partial<ChallengePublic> = {}): ChallengePublic {
  return {
    code: challengeCode(name),
    status: "open",
    creator: card(ME, ME.rapid),
    tc: challengeTc("10+0", "rapid"),
    rated: true,
    creatorColor: "random",
    startFrom: "start",
    position: null,
    studySeconds: 0,
    expiresAt: isoAt(days(1)),
    createdAt: isoAt(0),
    gameRef: null,
    ...over,
  };
}
export const challengeUrl = (code: string): string => `${SITE}/join/${code}`;

const opera = must(POSITIONS.find((p) => p.slug === "opera-game"));
export const LEGEND_POSITION: ChallengePublic["position"] = { slug: "opera-game", name: "The Opera Game", event: "Paris", year: 1858, sideToMove: "w", afterLabel: afterLabel("opera-game"), fen: opera.fen };
const BLITZ53 = challengeTc("5+3", "blitz");

export const CHALLENGES: ChallengePublic[] = [
  challenge("mine"),
  challenge("mine-opera", { tc: BLITZ53, startFrom: "legend", position: LEGEND_POSITION, studySeconds: 30, rated: false }),
  challenge("vera", { creator: card(PEOPLE.vera, PEOPLE.vera.blitz), tc: BLITZ53, startFrom: "legend", position: LEGEND_POSITION, studySeconds: 30, rated: false, createdAt: isoAt(-minutes(4)), expiresAt: isoAt(days(1) - minutes(4)) }),
  challenge("accepted", { creator: card(PEOPLE.tal, PEOPLE.tal.rapid), status: "accepted", gameRef: refOf("live:friend"), createdAt: isoAt(-minutes(40)), expiresAt: isoAt(hours(23)) }),
  challenge("expired", { creator: card(PEOPLE.martin, PEOPLE.martin.rapid), status: "expired", createdAt: isoAt(-days(3)), expiresAt: isoAt(-days(2)) }),
  challenge("declined", { status: "declined", createdAt: isoAt(-hours(2)), expiresAt: isoAt(hours(22)) }),
  challenge("cancelled", { creator: card(PEOPLE.lucena, PEOPLE.lucena.rapid), status: "cancelled", createdAt: isoAt(-hours(5)), expiresAt: isoAt(hours(19)) }),
];

// ── Shared positions ───────────────────────────────────────────────────────────────────────────────────────────
export const SHARED_CODE = codeOf("shared:shirov");
export const sharedUrl = (code: string): string => `${SITE}/s/${code}`;
export const sharedPosition = (over: Record<string, unknown> = {}) => {
  const p = must(POSITIONS.find((x) => x.slug === "topalov-shirov-1998"));
  return {
    code: SHARED_CODE,
    fen: p.fen,
    sideToMove: p.sideToMove,
    title: "Topalov vs Shirov",
    subtitle: "Linares 1998",
    themes: ["endgame"],
    note: "Can you find the move without the engine?",
    sharer: { displayName: PEOPLE.vera.name, username: PEOPLE.vera.username, ref: PEOPLE.vera.ref },
    positionSlug: p.slug,
    defaultTc: p.tc,
    imageVersion: 1,
    createdAt: isoAt(-hours(20)),
    ...over,
  };
};

// ── Practice from a position ───────────────────────────────────────────────────────────────────────────────────
export function practiceOfGame(g: LibGame, ply: number): PracticeContextDTO {
  const fen = must(g.replay.fens[ply]);
  const move = Math.floor((g.pool.startPly + ply) / 2) + 1;
  return {
    source: "game",
    fen,
    sideToMove: fen.split(" ")[1] as "w",
    humanColor: g.you,
    title: `Your game vs ${g.opponent.name}`,
    fromLabel: `From move ${move}`,
    botElo: 1200,
    backHref: `/review/${g.ref}`,
    compareHref: null,
    planLine: null,
  };
}
export function practiceOfPosition(slug: string): PracticeContextDTO {
  const p = must(POSITIONS.find((x) => x.slug === slug));
  return { source: "position", fen: p.fen, sideToMove: p.sideToMove, humanColor: p.heroSide, title: positionName(slug), fromLabel: `${p.white} vs ${p.black}, ${p.year}`.slice(0, 80), botElo: 1200, backHref: `/legends/${slug}`, compareHref: null, planLine: p.blurb };
}
