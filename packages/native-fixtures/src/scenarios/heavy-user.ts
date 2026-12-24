// heavy-user: long lists, long names and big numbers. For layout and scrolling, not for content: a cloned game of the
// archive opens the same long review as every other one.
import type { GameRowDTO } from "@repo/contracts/http/games";
import * as A from "../account";
import { CARDS } from "../bank";
import * as Coach from "../coach";
import { gameByKey, LIBRARY, type LibGame } from "../library";
import * as Misc from "../misc";
import { ME } from "../people";
import * as Play from "../play";
import * as R from "../review";
import * as T from "../tournaments";
import * as Train from "../training";
import { days, hours, isoAt, minutes, must, refOf } from "../util";
import { Scenario } from "../writer";
import { PAGE } from "./member-default";

const ROWS = 300;
const TOTAL = { all: 48_213, replay: 11_904, chesscom: 29_870, lichess: 6_439 };
const LONG_NAME = "Endgame-Enthusiast-From-Llanfairpwll-87";
const FIRST = ["Brilliant", "Sleepless", "Unstoppable", "Methodical", "Extraordinary", "Grandfatherly", "Hypercautious"];
const SECOND = ["Fianchetto", "Counterattacker", "Zwischenzug", "Overprotector", "Kingside_Stormer", "Nimzo_Indian"];
const handle = (i: number): string => `${FIRST[i % FIRST.length]}_${SECOND[i % SECOND.length]}_${1000 + i * 7}`;

/** A ReplayChess username of the full 20 characters. */
const username = (i: number): string => `${["Fianchetto_Fan", "KingsideStorm", "Zwischenzuger", "Overprotector", "MinorityAttack", "NimzoIndianNed"][i % 6]}_${"W".repeat(20)}`.slice(0, 16) + String(1000 + i);

/** The longest game of the library, against somebody with a very long name. */
const LONG_GAME: LibGame = { ...gameByKey("arena-3"), opponent: { name: LONG_NAME, rating: 2_804, person: null, botElo: null }, yourRating: 2_847 };

function row(i: number): GameRowDTO {
  const r = R.rowOf(must(LIBRARY[i % LIBRARY.length]));
  const playedAt = isoAt(-hours(i * 3 + 1));
  return { ...r, ref: refOf(`heavy:${i}`), opponent: { ...r.opponent, name: i % 3 === 0 ? handle(i) : r.opponent.name, rating: 2_300 + ((i * 37) % 560) }, playedAt, playedAtLabel: R.dateLabel(playedAt) };
}

function crowdArena() {
  const crowd: T.PlayerSeed[] = Array.from({ length: 499 }, (_, i) => ({ ref: refOf(`crowd:${i}`), name: username(i), rating: 2_700 - ((i * 53) % 1_900), avatar: null }));
  return T.arena({
    slug: "christmas-eve-arena",
    name: "The Seventeenth International Christmas Eve Arena of the Extraordinarily Patient Endgame Players",
    description: "Sixty minutes with five hundred players, every game from the Opera Game or the Game of the Century. Win twice in a row and your points double until you stop winning. Draws count one point. You can join until ten minutes before the end, and leave whenever dinner is ready.",
    clock: T.CLOCK.blitz32,
    minutes: 60,
    positions: ["opera-game", "byrne-fischer-1956", "kasparov-topalov-1999", "anderssen-kieseritzky-1851", "topalov-shirov-1998"],
    cap: 500,
    phase: "live",
    startsAt: isoAt(-minutes(24)),
    field: crowd,
    joined: true,
    rounds: 9,
    liveGames: 231,
  });
}

export function heavyUser(): Scenario {
  const s = new Scenario("heavy-user", "Long lists, long names, big numbers", "member-default");
  const me = A.me("yearly");
  const badges = { bankDue: 1_284, trainDot: true, weaknessReady: true };
  s.ok("me.get", { ...me, user: { ...me.user, ratingLabel: "Rapid 2847" }, badges });
  s.ok("me.badges", badges);

  // The archive: 10 pages of 30 rows, with the count of a much longer one.
  const rows = Array.from({ length: ROWS }, (_, i) => row(i));
  for (let from = 0; from < ROWS; from += PAGE) {
    const page = from / PAGE + 1;
    const nextCursor = from + PAGE < ROWS ? `p${page + 1}` : null;
    s.ok("me.games", rows.slice(from, from + PAGE), page === 1 ? { meta: { nextCursor, filteredTotal: TOTAL.all, counts: TOTAL } } : { query: { cursor: `p${page}` }, meta: { nextCursor } });
  }
  s.ok("me.games", [], { query: { limit: "0" }, meta: { nextCursor: null, filteredTotal: TOTAL.all, counts: TOTAL } });
  s.ok("games.detail", Play.gameDetail(LONG_GAME));
  s.ok("review.get", R.reviewOf(LONG_GAME));
  s.ok("review.status", R.statusOf(LONG_GAME));
  s.ok("review.completeView", R.completeViewOf(LONG_GAME));

  const home = A.home();
  s.ok("home.get", {
    ...home,
    stats: { gamesThisWeek: 412, ratingLabel: { headline: "Rapid 2847", week: "Rapid 2791 → 2847 since Monday" } },
    continue: home.continue && { ...home.continue, opponent: LONG_NAME.slice(0, 40), opponentRating: 2_804 },
    bank: { ...home.bank, due: 1_284, total: 9_999, estMin: 640 },
    week: { ...home.week, games: 412, puzzles: 1_938 },
    recent: home.recent.map((r, i) => ({ ...r, opponent: handle(i).slice(0, 40), opponentRating: 2_300 + i * 61 })),
  });

  const bank = Train.bankPage();
  const facets = { theme: bank.facets.theme.map((f) => ({ ...f, n: f.n * 123 })), phase: bank.facets.phase.map((f) => ({ ...f, n: f.n * 123 })), source: bank.facets.source.map((f) => ({ ...f, n: f.n * 123 })) };
  const big = { ...bank, counts: { due: 30, dueRaw: 1_284, all: CARDS.length * 123, capRemaining: 30, cap: 30 }, facets, start: { kind: "new" as const, n: 30 } };
  s.ok("train.bank", { ...big, rows: bank.rows.slice(0, 50) }, { meta: { nextCursor: "p2", complete: false } });
  s.ok("train.bank", { ...big, rows: bank.rows.slice(50) }, { query: { cursor: "p2" }, meta: { nextCursor: null, complete: false } });
  const today = Train.today();
  s.ok("train.today", { ...today, plannedMinutes: 118, streak: { ...today.streak, current: 1_204, best: 1_204 }, due: { ...today.due, shown: 30, raw: 1_284, capRemaining: 30, cap: 30, waitingLine: "1254 more wait for later days. FSRS keeps it to 30 a day." }, allTraining: { ...today.allTraining, bank: { due: 30, total: 9_963 } }, puzzleRating: { value: 2_911, provisional: false } });

  for (const pool of ["bullet", "blitz", "rapid"] as const) {
    const st = A.stats(pool);
    s.ok("me.stats", { ...st, games: 11_904, wins: 7_132, draws: 1_020, losses: 3_752, highlights: { ...st.highlights, highest: { rating: 2_902, at: isoAt(-days(41)) }, bestStreak: st.highlights.bestStreak && { ...st.highlights.bestStreak, n: 37 }, avgOpponent: 2_655 } }, { query: { pool } });
  }
  const own = A.ownProfile();
  const pools = { rating: 2_847, peak: 2_902, games: 11_904, provisional: false };
  s.ok("me.profile.overview", {
    ...own,
    player: { ...own.player, headline: { label: "Rapid", rating: 2_847 }, bio: "Twenty-one years of rapid and blitz, mostly after midnight. I collect lost rook endings and annotate every one of them. Ask me about the Lucena position, twice.", ratings: { bullet: pools, blitz: { ...pools, rating: 2_790 }, rapid: pools }, gamesTotal: TOTAL.all, gamesImported: TOTAL.chesscom + TOTAL.lichess },
  });

  s.ok("me.blocks.list", Array.from({ length: 20 }, (_, i) => ({ username: `blocked_player_${100 + i}`, displayName: handle(i).slice(0, 40), avatarUrl: null, initials: R.initials(handle(i)), blockedAt: isoAt(-days(i + 1)) })), { meta: { nextCursor: "p2" } });
  s.ok("me.blocks.list", Array.from({ length: 14 }, (_, i) => ({ username: `blocked_player_${120 + i}`, displayName: handle(i + 20).slice(0, 40), avatarUrl: null, initials: R.initials(handle(i + 20)), blockedAt: isoAt(-days(i + 30)) })), { query: { cursor: "p2" }, meta: { nextCursor: null } });
  s.ok("accounts.list", { items: [A.account("chesscom", { importedCount: TOTAL.chesscom, skippedCount: 1_317, username: LONG_NAME.slice(0, 25), displayName: LONG_NAME.slice(0, 25), totalRatedGames: 31_187 }), A.account("lichess", { importedCount: TOTAL.lichess })] });

  // An arena with 500 players.
  const arena = crowdArena();
  const params = { slug: arena.slug };
  s.ok("tournaments.get", T.snapshot(arena), { params });
  const pageSize = 50;
  for (let after = 0; after < arena.rows.length; after += pageSize) s.ok("tournaments.standings", T.standings(arena, after, pageSize), { params, ...(after ? { query: { after: String(after) } } : {}) });
  const people = T.participants(arena);
  for (let from = 0, n = 1; from < people.length; from += pageSize, n++) s.ok("tournaments.participants", people.slice(from, from + pageSize), { params, ...(n > 1 ? { query: { cursor: `p${n}` } } : {}), meta: { nextCursor: from + pageSize < people.length ? `p${n + 1}` : null } });
  s.ok("tournaments.me", T.myState(arena), { params });
  const weekly = Array.from({ length: 24 }, (_, i) => T.arena({ slug: `weekly-arena-${i + 1}`, name: `Weekly Marathon Arena for Players Who Never Resign, Round ${i + 1}`, description: "Four hours, five positions, no mercy.", clock: T.CLOCK.blitz53, minutes: 240, positions: ["opera-game", "topalov-shirov-1998"], cap: null, phase: "upcoming", startsAt: isoAt(days(i + 1)), field: arena.field.slice(i, i + 40), joined: i % 2 === 0 }));
  const all = [arena, ...T.ARENAS.filter((a) => a.slug !== arena.slug), ...weekly];
  for (const tab of ["live", "upcoming", "finished"] as const) {
    const { counts, items } = T.list(tab, all);
    for (let from = 0; from === 0 || from < items.length; from += 20) {
      const page = from / 20 + 1;
      s.ok("tournaments.list", { counts, items: items.slice(from, from + 20) }, { query: { tab, ...(page > 1 ? { cursor: `p${page}` } : {}) }, meta: { nextCursor: from + 20 < items.length ? `p${page + 1}` : null } });
    }
  }
  s.ok("me.tournaments", T.mine(all));

  // A long conversation: 20 messages on the screen, 20 more a page up.
  const pairs = [...Coach.olderMessages(), ...Coach.generalMessages()];
  const talk = (page: number) => Array.from({ length: 20 }, (_, i) => ({ ...must(pairs[i % pairs.length]), ref: Coach.messageRef(`heavy:${page}:${i}`), createdAt: isoAt(-days(page + 1) + minutes(i * 3)) }));
  const context = Coach.generalContext({ messages: talk(0), nextCursor: "p2" });
  s.ok("coach.context", context, { query: { scope: "general" } });
  s.ok("coach.threads.messages", { items: talk(1), nextCursor: "p3" }, { params: { ref: Coach.GENERAL_THREAD } });
  s.ok("coach.threads.messages", { items: talk(2), nextCursor: null }, { params: { ref: Coach.GENERAL_THREAD }, query: { cursor: "p3" } });
  s.ok("me.deletionPreview", Misc.deletionPreview({ username: ME.username, counts: { games: TOTAL.all, mistakes: 9_963, linkedAccounts: 2 } }));
  return s;
}
