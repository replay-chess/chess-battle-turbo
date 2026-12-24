// Arena tournaments. The standings are played out: every round pairs the field, every result scores with the server's
// own arena rule, and the member's games are the games of the library, so the three pages (standings, results, my
// results) always agree.
import type { InviteData, MyResults, MyTournamentItem, MyTournamentState, ParticipantRow, PersonLite, PositionView, ResultsData, StandingRow, StandingsData, TopBoardView, TournamentCard, TournamentDetail, TournamentSnapshot } from "@repo/contracts/http/tournaments";
import { Chess } from "chess.js";
import { DEFAULT_SCORING, scoreSequence, type Outcome } from "../../../packages/domain/src/tournaments/scoring";
import { POSITIONS, positionName } from "./catalog";
import { graded } from "./grade";
import { LIBRARY, type LibGame } from "./library";
import { ME, PEOPLE } from "./people";
import { initials, SITE } from "./review";
import { codeOf, isoAt, minutes, must, NOW_MS, refOf, utc } from "./util";

type Clock = TournamentCard["clock"];
const CLOCK: Record<"bullet21" | "blitz32" | "blitz30" | "blitz53" | "rapid100", Clock> = {
  bullet21: { initialSeconds: 120, incrementSeconds: 1, label: "Bullet 2+1", pool: "bullet" },
  blitz32: { initialSeconds: 180, incrementSeconds: 2, label: "Blitz 3+2", pool: "blitz" },
  blitz30: { initialSeconds: 180, incrementSeconds: 0, label: "Blitz 3+0", pool: "blitz" },
  blitz53: { initialSeconds: 300, incrementSeconds: 3, label: "Blitz 5+3", pool: "blitz" },
  rapid100: { initialSeconds: 600, incrementSeconds: 0, label: "Rapid 10+0", pool: "rapid" },
};

const NOTE: Record<string, string> = {
  "opera-game": "Morphy’s position after 9…b5.",
  "byrne-fischer-1956": "Fischer’s position after 17.Kf1.",
  "kasparov-topalov-1999": "Kasparov’s position after 23…Qd6.",
  "anderssen-kieseritzky-1851": "Anderssen’s position after 17…Qxb2.",
  "topalov-shirov-1998": "Shirov’s position before 47…Bh3.",
};
const positionsOf = (slugs: readonly string[]): PositionView[] =>
  slugs.map((slug, order) => {
    const p = must(POSITIONS.find((x) => x.slug === slug));
    return { order, label: `${positionName(slug)}, ${p.event} ${p.year}`.slice(0, 80), fen: p.fen, sideToMove: p.sideToMove, note: NOTE[slug] ?? null };
  });

type PlayerSeed = { ref: string; name: string; rating: number; avatar: string | null };
const seedOf = (p: { ref: string; username: string; blitz: number; avatar: string | null }): PlayerSeed => ({ ref: p.ref, name: p.username, rating: p.blitz, avatar: p.avatar });
const FRIENDS: PlayerSeed[] = Object.values(PEOPLE).map(seedOf);
const MORE = ["caro_kann_kim", "fianchetto_fi", "outpost_olga", "pinned_pete", "skewer_sam", "luft_lars", "hanging_pawn7", "sicilian_sue", "berlin_wall_b", "king_walk_ken", "open_file_ola", "smothered_sid", "en_passant_eve", "x_ray_xavi", "minority_max", "isolani_ida", "tempo_tilda", "castle_long_cy", "quiet_queen_q", "back_rank_ben"].map((name, i): PlayerSeed => ({ ref: refOf(`arena-player:${name}`), name, rating: 1010 + ((i * 137) % 420), avatar: null }));
const SELF: PlayerSeed = seedOf(ME);

const personOf = (p: PlayerSeed): PersonLite => ({ ref: p.ref, username: p.name, displayName: p.name, initials: initials(p.name), avatarUrl: p.avatar, rating: p.rating });

// ── Playing it out ─────────────────────────────────────────────────────────────────────────────────────────────
function random(seed: string): () => number {
  let h = 0x811c9dc5;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  return () => {
    h = (h + 0x6d2b79f5) >>> 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}
type Played = { outcome: Outcome; plyCount: number };
const inverse: Record<Outcome, Outcome> = { win: "loss", loss: "win", draw: "draw" };

function playOut(slug: string, field: readonly PlayerSeed[], rounds: number, mine: readonly { opponent: string; outcome: Outcome }[]): Map<string, Played[]> {
  const rand = random(slug);
  const games = new Map<string, Played[]>(field.map((p) => [p.ref, []]));
  const add = (a: PlayerSeed, b: PlayerSeed, outcome: Outcome) => {
    const plyCount = 30 + Math.floor(rand() * 50);
    must(games.get(a.ref)).push({ outcome, plyCount });
    must(games.get(b.ref)).push({ outcome: inverse[outcome], plyCount });
  };
  for (let round = 0; round < rounds; round++) {
    const own = mine[round];
    let pool = field.filter((p) => p.ref !== SELF.ref);
    if (own) {
      const opponent = must(field.find((p) => p.name === own.opponent), own.opponent);
      add(SELF, opponent, own.outcome);
      pool = pool.filter((p) => p !== opponent);
    }
    // Some players sit a round out: not everybody plays the same number of games.
    const order = pool.map((p) => ({ p, key: rand() })).sort((a, b) => a.key - b.key).map((x) => x.p);
    const resting = Math.floor(rand() * Math.max(1, order.length / 4));
    const active = order.slice(resting);
    for (let i = 0; i + 1 < active.length; i += 2) {
      const a = must(active[i]);
      const b = must(active[i + 1]);
      const expected = 1 / (1 + 10 ** ((b.rating - a.rating) / 400));
      const roll = rand();
      add(a, b, roll < 0.06 ? "draw" : rand() < expected ? "win" : "loss");
    }
  }
  return games;
}

// ── The arenas ─────────────────────────────────────────────────────────────────────────────────────────────────
type Phase = TournamentCard["phase"];
export type Arena = {
  slug: string;
  ref: string;
  name: string;
  description: string;
  clock: Clock;
  minutes: number;
  positions: string[];
  field: PlayerSeed[];
  cap: number | null;
  phase: Phase;
  startsAt: string;
  joined: boolean;
  host: PlayerSeed | null;
  visibility: "public" | "invite";
  liveGames: number;
  code: string;
  myGames: LibGame[];
  rows: StandingRow[];
};
type Seed = Pick<Arena, "slug" | "name" | "description" | "clock" | "minutes" | "positions" | "cap" | "phase" | "startsAt"> & { field: PlayerSeed[]; joined?: boolean; host?: PlayerSeed; visibility?: "invite"; liveGames?: number; rounds?: number };

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function arena(s: Seed): Arena {
  const myGames = LIBRARY.filter((g) => g.tournament === s.slug).sort((a, b) => a.playedAt.localeCompare(b.playedAt));
  const joined = s.joined ?? myGames.length > 0;
  const missing = myGames.map((g) => g.opponent.person).filter((p) => p && !s.field.some((f) => f.ref === p.ref));
  const field = [...s.field, ...missing.map((p) => seedOf(must(p))), ...(joined ? [SELF] : [])];
  const played = s.rounds ? playOut(s.slug, field, s.rounds, myGames.map((g) => ({ opponent: g.opponent.name, outcome: g.result }))) : new Map<string, Played[]>();
  const rows = field
    .map((p, joinOrder) => ({ p, joinOrder, t: scoreSequence(played.get(p.ref) ?? [], DEFAULT_SCORING).totals }))
    .sort((a, b) => b.t.score - a.t.score || a.t.gamesPlayed - b.t.gamesPlayed || a.joinOrder - b.joinOrder)
    .map(({ p, t }, i): StandingRow => ({ rank: i + 1, prevRank: null, player: personOf(p), games: t.gamesPlayed, score: t.score, w: t.wins, d: t.draws, l: t.losses, streak: t.streak, fire: t.fire }));
  return { visibility: "public", liveGames: 0, ...s, ref: refOf(`tournament:${s.slug}`), field, joined, host: s.host ?? null, code: codeOf(`tournament:${s.slug}`, CROCKFORD), myGames, rows };
}

const f = (...names: (keyof typeof PEOPLE)[]): PlayerSeed[] => names.map((n) => seedOf(PEOPLE[n]));

export const ARENAS: Arena[] = [
  arena({ slug: "christmas-eve-arena", name: "Christmas Eve Arena", description: "Sixty minutes, every game from the Opera Game or the Game of the Century. Win twice in a row and your points double.", clock: CLOCK.blitz32, minutes: 60, positions: ["opera-game", "byrne-fischer-1956"], cap: 64, phase: "live", startsAt: utc("2026-12-24T18:00"), field: [...FRIENDS, ...MORE.slice(0, 9)], joined: true, liveGames: 9, rounds: 5 }),
  arena({ slug: "bullet-before-dinner", name: "Bullet Before Dinner", description: "Thirty minutes of 2+1 from Kasparov’s Immortal.", clock: CLOCK.bullet21, minutes: 30, positions: ["kasparov-topalov-1999"], cap: 32, phase: "live", startsAt: utc("2026-12-24T18:15"), field: [...f("hyper", "rider", "wannabe"), ...MORE.slice(9, 18)], joined: false, liveGames: 5, rounds: 4 }),
  arena({ slug: "immortal-game-night", name: "Immortal Game Night", description: "Sacrifice first, count later. Every game starts from Anderssen’s position in the Immortal Game.", clock: CLOCK.blitz53, minutes: 75, positions: ["anderssen-kieseritzky-1851"], cap: 32, phase: "lobby", startsAt: utc("2026-12-24T19:00"), field: f("zug", "quiet", "rook", "martin", "enjoyer", "pawn", "opposite"), joined: false }),
  arena({ slug: "boxing-day-blitz", name: "Boxing Day Blitz", description: "Five legend positions, one hour, 5+3.", clock: CLOCK.blitz53, minutes: 60, positions: ["opera-game", "byrne-fischer-1956", "kasparov-topalov-1999", "anderssen-kieseritzky-1851", "topalov-shirov-1998"], cap: 128, phase: "upcoming", startsAt: utc("2026-12-26T16:00"), field: [...f("vera", "tal", "lucena", "bishop", "zug"), ...MORE.slice(2, 13)], joined: true }),
  arena({ slug: "owls-and-friends", name: "Owls and Friends", description: "A private arena for the Thursday group. Bring snacks.", clock: CLOCK.blitz32, minutes: 45, positions: ["opera-game", "topalov-shirov-1998"], cap: 16, phase: "upcoming", startsAt: utc("2026-12-27T19:30"), field: f("vera", "tal", "martin", "quiet"), joined: true, host: SELF, visibility: "invite" }),
  arena({ slug: "endgame-evening", name: "Endgame Evening", description: "Rapid games from Shirov’s bishop ending. No opening theory needed.", clock: CLOCK.rapid100, minutes: 90, positions: ["topalov-shirov-1998"], cap: 48, phase: "upcoming", startsAt: utc("2026-12-29T19:00"), field: [...f("lucena", "opposite", "quiet"), ...MORE.slice(5, 9)], joined: false }),
  arena({ slug: "new-year-morphy-cup", name: "New Year Morphy Cup", description: "Start the year the way Morphy would: develop, open lines, attack the king.", clock: CLOCK.blitz53, minutes: 60, positions: ["opera-game"], cap: 256, phase: "upcoming", startsAt: utc("2027-01-01T17:00"), field: [...f("vera", "hyper", "wannabe", "bishop", "enjoyer", "zug"), ...MORE], joined: false }),
  arena({ slug: "midwinter-opera-arena", name: "Midwinter Opera Arena", description: "An hour of 3+2 from the Opera Game.", clock: CLOCK.blitz32, minutes: 60, positions: ["opera-game"], cap: 64, phase: "finished", startsAt: utc("2026-12-22T19:00"), field: [...FRIENDS, ...MORE.slice(3, 8)], rounds: 7 }),
  arena({ slug: "fischer-friday", name: "Fischer Friday", description: "Every game from the Game of the Century.", clock: CLOCK.blitz30, minutes: 45, positions: ["byrne-fischer-1956"], cap: 32, phase: "finished", startsAt: utc("2026-12-18T20:00"), field: [...f("wannabe", "lucena", "hyper", "vera"), ...MORE.slice(6, 20)], joined: false, rounds: 8 }),
  arena({ slug: "kasparov-night", name: "Kasparov Night", description: "Kasparov’s Immortal, seventy-five minutes.", clock: CLOCK.blitz32, minutes: 75, positions: ["kasparov-topalov-1999"], cap: 64, phase: "finished", startsAt: utc("2026-12-15T19:30"), field: [...f("rider", "vera", "tal", "rook", "enjoyer"), ...MORE.slice(0, 13)], rounds: 8 }),
  arena({ slug: "game-of-the-century-cup", name: "Game of the Century Cup", description: "Black to move, and a queen to give away.", clock: CLOCK.blitz32, minutes: 60, positions: ["byrne-fischer-1956"], cap: 64, phase: "finished", startsAt: utc("2026-12-06T19:45"), field: [...f("bishop", "zug", "martin", "pawn", "opposite", "lucena"), ...MORE.slice(8, 20)], rounds: 6 }),
];
export const arenaBySlug = (slug: string): Arena => must(ARENAS.find((a) => a.slug === slug), slug);

const plus = (iso: string, ms: number): string => new Date(Date.parse(iso) + ms).toISOString();
export const endsAtOf = (a: Arena): string => plus(a.startsAt, minutes(a.minutes));

export function card(a: Arena): TournamentCard {
  const running = a.phase !== "upcoming" && a.phase !== "lobby" && a.phase !== "cancelled";
  const top = a.phase === "live" || a.phase === "finished" ? a.rows.map((r) => r.player) : [...a.field].sort((x, y) => y.rating - x.rating).map(personOf);
  const positions = positionsOf(a.positions);
  return {
    ref: a.ref,
    slug: a.slug,
    name: a.name,
    description: a.description,
    clock: a.clock,
    durationMinutes: a.minutes,
    source: must(positions[0]),
    positionsCount: positions.length,
    players: a.field.length,
    cap: a.cap,
    liveGames: a.liveGames,
    phase: a.phase,
    startsAt: a.startsAt,
    lobbyOpensAt: plus(a.startsAt, -minutes(60)),
    endsAt: running ? endsAtOf(a) : null,
    lateJoinUntil: running ? plus(endsAtOf(a), -minutes(10)) : null,
    finishedAt: a.phase === "finished" ? plus(endsAtOf(a), minutes(4)) : null,
    scoring: { win: 2, draw: 1, fire: true },
    topAvatars: top.slice(0, 5),
    visibility: a.visibility,
  };
}
export const detail = (a: Arena): TournamentDetail => ({ ...card(a), host: a.host ? personOf(a.host) : null, positions: positionsOf(a.positions), startedAt: a.phase === "live" || a.phase === "finished" ? a.startsAt : null, cancelledReason: null });

/** The leader's game: the Opera Game itself, move 14, Black to move. */
const OPERA_LINE = ["Nxb5", "cxb5", "Bxb5+", "Nbd7", "O-O-O", "Rd8", "Rxd7", "Rxd7", "Rd1", "Qe6", "Bxd7+", "Nxd7", "Qb8+", "Nxb8", "Rd8#"];
export function topBoard(a: Arena, plies = 9): TopBoardView {
  const chess = new Chess(must(POSITIONS.find((p) => p.slug === "opera-game")).fen);
  const moves = OPERA_LINE.slice(0, plies).map((san) => chess.move(san));
  const last = must(moves.at(-1));
  const [first, second] = [must(a.rows[0]), must(a.rows[1])];
  const side = (r: StandingRow) => ({ ...r.player, rank: r.rank, score: r.score, fire: r.fire });
  const spent = [9_000, 14_000, 21_000, 32_000, 27_000, 55_000, 39_000, 71_000, 46_000, 88_000, 52_000, 96_000, 61_000, 99_000, 64_000];
  const left = (parity: 0 | 1) => 180_000 - (spent.slice(0, plies).filter((_, i) => i % 2 === parity).at(-1) ?? 0) + 2_000 * Math.ceil(plies / 2);
  return { gameRef: refOf(`${a.slug}:top`), moveNo: chess.moveNumber(), fen: chess.fen(), lastMove: [last.from, last.to], clocks: { w: left(0), b: left(1), run: chess.isGameOver() ? null : chess.turn(), at: NOW_MS - 4_000 }, white: side(first), black: side(second), gamesPlayed: { w: first.games, b: second.games } };
}

/** Every finished game adds one version. */
export const versionOf = (a: Arena): number => a.rows.reduce((n, r) => n + r.games, 0) / 2;
export const snapshot = (a: Arena): TournamentSnapshot => ({ tournament: detail(a), standingsVersion: versionOf(a), topBoardHint: a.phase === "live" ? topBoard(a) : null, serverNow: NOW_MS });
export const standings = (a: Arena, after = 0, limit = 50): StandingsData => ({ version: versionOf(a), total: a.rows.length, rows: a.rows.slice(after, after + limit) });

export function participants(a: Arena): ParticipantRow[] {
  return [...a.field]
    .map((p, order) => ({ p, order }))
    .sort((x, y) => y.p.rating - x.p.rating || x.order - y.order)
    .map(({ p, order }, i) => ({ player: personOf(p), seed: i + 1, joinedAt: plus(a.startsAt, -minutes(a.phase === "upcoming" ? 60 * 50 - order * 37 : 55 - order)), tags: a.host?.ref === p.ref ? ["host" as const] : [] }))
    .map((r) => ({ ...r, joinedAt: Date.parse(r.joinedAt) > NOW_MS ? isoAt(-minutes(30 + r.seed * 7)) : r.joinedAt }));
}

const inviteUrl = (a: Arena): string => `${SITE}/join-tournament/${a.code}?i=kn8.4T7QHW`;
export function myState(a: Arena, over: Partial<MyTournamentState> = {}): MyTournamentState {
  const seed = participants(a).find((p) => p.player.ref === ME.ref)?.seed ?? null;
  return {
    participant: a.joined,
    isHost: a.host?.ref === ME.ref,
    canLeave: a.joined && (a.phase === "upcoming" || a.phase === "lobby"),
    seed,
    of: a.field.length,
    row: a.joined && (a.phase === "live" || a.phase === "finished") ? must(a.rows.find((r) => r.player.ref === ME.ref)) : null,
    state: a.joined ? "idle" : "not_participant",
    currentGameRef: null,
    inviteUrl: a.joined ? inviteUrl(a) : null,
    accessCode: a.joined && a.visibility === "invite" ? a.code : null,
    entitled: true,
    ...over,
  };
}
/** The member's state right after joining. */
export function joinedState(a: Arena): MyTournamentState {
  const field = [...a.field, SELF];
  const seed = [...field].sort((x, y) => y.rating - x.rating).indexOf(SELF) + 1;
  const row: StandingRow = { rank: field.length, prevRank: null, player: personOf(SELF), games: 0, score: 0, w: 0, d: 0, l: 0, streak: 0, fire: false };
  return { participant: true, isHost: false, canLeave: a.phase !== "live", seed, of: field.length, row: a.phase === "live" ? row : null, state: "idle", currentGameRef: null, inviteUrl: inviteUrl(a), accessCode: null, entitled: true };
}

export function results(a: Arena): ResultsData {
  return { tournament: { slug: a.slug, name: a.name, finishedAt: must(card(a).finishedAt), clock: a.clock, players: a.field.length }, podium: a.rows.slice(0, 3), standings: a.rows };
}

export function myResults(a: Arena): MyResults {
  const row = a.rows.find((r) => r.player.ref === ME.ref);
  if (!row) return { played: false, rank: null, of: a.field.length, score: 0, games: 0, w: 0, d: 0, l: 0, ratingDelta: null, bestGame: null, coachMoments: null, pendingAnalyses: 0, rows: [] };
  const { awards } = scoreSequence(a.myGames.map((g) => ({ outcome: g.result, plyCount: g.pool.moves.length })), DEFAULT_SCORING);
  const personLite = (g: LibGame): PersonLite => ({ ...personOf(seedOf(must(g.opponent.person))), rating: g.opponent.rating });
  const best = [...a.myGames].sort((x, y) => (graded(y).result.accuracy[y.you] ?? 0) - (graded(x).result.accuracy[x.you] ?? 0)).find((g) => g.result === "win") ?? a.myGames[0];
  const note = best ? graded(best).content.headline : null;
  return {
    played: a.myGames.length > 0,
    rank: row.rank,
    of: a.field.length,
    score: row.score,
    games: row.games,
    w: row.w,
    d: row.d,
    l: row.l,
    ratingDelta: a.myGames.reduce((n, g) => n + (g.rating ? g.rating.after - g.rating.before : 0), 0),
    bestGame: best ? { gameRef: best.ref, headline: note && /^(Clean game|Played like )/.test(note) ? note.slice(0, 80) : `${Math.round(graded(best).result.accuracy[best.you] ?? 0)}% accuracy`, opponent: personLite(best) } : null,
    coachMoments: a.myGames.reduce((n, g) => n + graded(g).content.moments.length, 0),
    pendingAnalyses: 0,
    rows: a.myGames.map((g, i) => ({ gameRef: g.ref, result: g.result, opponent: personLite(g), note: graded(g).content.headline?.slice(0, 80) ?? null, points: must(awards[i]).points, fire: i > 0 && must(awards[i - 1]).fire, playedAt: g.playedAt })).reverse(),
  };
}

export const inviteOf = (a: Arena, over: Partial<InviteData> = {}): InviteData => ({ tournament: card(a), format: "arena", inviter: personOf(seedOf(PEOPLE.vera)), joinState: a.phase === "live" ? "late_entry" : a.phase === "finished" ? "closed" : a.phase === "lobby" ? "starting_soon" : "open", serverNow: NOW_MS, ...over });

const TAB: Record<"live" | "upcoming" | "finished", readonly Phase[]> = { live: ["live", "finishing"], upcoming: ["lobby", "upcoming"], finished: ["finished"] };
export function list(tab: keyof typeof TAB, all: readonly Arena[] = ARENAS) {
  const publicOnes = all.filter((a) => a.visibility === "public");
  const of = (t: keyof typeof TAB) => publicOnes.filter((a) => TAB[t].includes(a.phase)).sort((a, b) => (t === "finished" ? b.startsAt.localeCompare(a.startsAt) : a.startsAt.localeCompare(b.startsAt)));
  return { counts: { live: of("live").length, upcoming: of("upcoming").length, finished: of("finished").length }, items: of(tab).map(card) };
}

export function mine(all: readonly Arena[] = ARENAS): { items: MyTournamentItem[] } {
  const order: Record<Phase, number> = { live: 0, finishing: 0, lobby: 1, upcoming: 1, finished: 2, cancelled: 3 };
  return {
    items: all
      .filter((a) => a.joined)
      .sort((a, b) => order[a.phase] - order[b.phase] || (a.phase === "finished" ? b.startsAt.localeCompare(a.startsAt) : a.startsAt.localeCompare(b.startsAt)))
      .map((a) => {
        const row = a.phase === "live" || a.phase === "finished" ? a.rows.find((r) => r.player.ref === ME.ref) : undefined;
        return { slug: a.slug, phase: a.phase, rank: row?.rank ?? null, score: row?.score ?? 0, card: card(a) };
      }),
  };
}

export { CLOCK, MORE, FRIENDS, SELF, personOf, seedOf, type PlayerSeed };
