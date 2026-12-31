// The contents of a data export (phase-10 plan §8.13 step 3, §11.3 "Export (GDPR Art. 20) covers every table that
// holds the user's data"): the eight entries of EXPORT_ENTRIES (@repo/contracts/http/account), each written by a
// keyset reader of EXPORT_PAGE rows so the archive streams with bounded memory however many games a member has.
//
//   games.pgn              every game the member played (all sources): the stored PGN (P3 writes it at the end of a
//                          game, P4 imports keep the provider's), else rebuilt from the UCI moves with chess.js; the
//                          `Site` tag points at the game's review page on WEB_APP_URL
//   reviews.json           per analysed game and side: accuracy, phase accuracy, headline, the summary sentences and
//                          the key moments (ply, judgement, best and played move) — no engine arrays, no PVs
//   mistake-bank.json      the Mistake Bank: position, best move, played move, themes, card state, last 3 results
//   training-history.json the review log: date, deck, card, theme, solved, grade
//   coach.json             coach threads and their messages (who said what, when)
//   settings.json          preferences and notification channels
//   profile.json           username, display name, bio, country, visibility, joined, linked account USERNAMES (never
//                          tokens), membership summary (plan, status, dates; never card data)
//   README.txt             what each file is
//
// Only the columns the worker role is granted (packages/db/scripts/roles/replay_worker*.sql; P10-WP5's grant patch
// adds the coach text, the attempt columns and the billing summary). Times are ISO strings from SQL (`to_char`), ids
// travel as text. No address, no token, no card data, no provider id anywhere in the archive.
import { Chess } from "chess.js";
import { JUDGEMENT_KEYS } from "@repo/chess-analysis/codec";
import { stmt, type Db, type Row } from "../../db/client";
import { throwIfAborted } from "../types";

/** Rows per keyset page (plan §8.13 "each written by a keyset reader of 500 rows"). */
export const EXPORT_PAGE = 500;
/** Coach threads per page (each carries its messages). */
export const EXPORT_COACH_PAGE = 100;

const iso = (col: string) => `to_char(${col}, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

export interface ExportCounts {
  games: number;
  reviews: number;
  mistakes: number;
  attempts: number;
  coachThreads: number;
}

export function emptyCounts(): ExportCounts {
  return { games: 0, reviews: 0, mistakes: 0, attempts: 0, coachThreads: 0 };
}

export interface ExportReadContext {
  db: Db;
  userId: string;
  signal: AbortSignal;
  /** WEB_APP_URL without a trailing slash (the PGN `Site` tags). */
  siteOrigin: string;
  counts: ExportCounts;
  pageSize?: number;
}

// ── games.pgn ────────────────────────────────────────────────────────────────────────────────────────────────────
export interface GameExportRow {
  id: string;
  ref: string;
  pgn: string | null;
  moves: string;
  startingFen: string;
  mode: string | null;
  source: string;
  whiteName: string | null;
  blackName: string | null;
  whiteRating: number | null;
  blackRating: number | null;
  outcome: string | null;
  endMethod: string | null;
  startedAt: string | null;
  initialTimeSeconds: number;
  incrementSeconds: number;
  ecoCode: string | null;
  openingName: string | null;
  externalUrl: string | null;
}

export function gamesPageStatement(userId: string, afterId: string, limit: number) {
  return stmt(
    `SELECT g.id::text AS id, g."referenceId" AS ref, g.pgn, g.moves, g."startingFen", g.mode::text AS mode, g.source::text AS source,
            g."whiteName", g."blackName", g."whiteRating", g."blackRating", g.outcome::text AS outcome, g."endMethod"::text AS "endMethod",
            ${iso(`COALESCE(g."startedAt", g."createdAt")`)} AS "startedAt", g."initialTimeSeconds", g."incrementSeconds",
            g."ecoCode", g."openingName", g."externalUrl"
       FROM game_players gp JOIN games g ON g.id = gp."gameId"
      WHERE gp."userId" = $1::bigint AND gp."gameId" > $2::bigint
      ORDER BY gp."gameId" LIMIT $3`,
    [userId, afterId, limit],
  );
}

const RESULT_OF: Record<string, string> = { WHITE: "1-0", BLACK: "0-1", DRAW: "1/2-1/2" };
const EVENT_OF: Record<string, string> = {
  LEGEND_BOT: "Replay Chess · Legend game",
  BOT: "Replay Chess · Bot game",
  FRIEND: "Replay Chess · Friend game",
  ONLINE: "Replay Chess · Online game",
  TOURNAMENT: "Replay Chess · Tournament game",
  IMPORTED: "Imported game",
};
/**
 * A header value every PGN reader takes: chess.js 1.4 (the export test's reader, and most web importers) cannot parse
 * the standard's `\"` escape, so a quote becomes an apostrophe and a backslash a slash (names only; never moves).
 */
const tagValue = (v: string) => v.replace(/\\/g, "/").replace(/"/g, "'").replace(/[\r\n]+/g, " ");

/** The review page of a game (the export's `Site`). */
export function reviewUrl(siteOrigin: string, ref: string): string {
  return `${siteOrigin}/review/${ref}`;
}

/** Sets (or adds) the `Site` tag of a stored PGN; the provider's own site stays as `Source`. */
export function withSiteTag(pgn: string, site: string): string {
  const text = pgn.replace(/\r\n/g, "\n").trim();
  const re = /^\[Site\s+"((?:[^"\\]|\\.)*)"\]\s*$/m;
  const m = re.exec(text);
  if (m) {
    const previous = m[1]!;
    const replacement = `[Site "${tagValue(site)}"]` + (previous && previous !== site && !/^\[Source /m.test(text) ? `\n[Source "${previous}"]` : "");
    return text.replace(re, replacement);
  }
  if (text.startsWith("[")) return `[Site "${tagValue(site)}"]\n${text}`;
  return `[Site "${tagValue(site)}"]\n\n${text}`;
}

function dateTag(isoText: string | null): string {
  if (!isoText) return "????.??.??";
  return isoText.slice(0, 10).replace(/-/g, ".");
}

/** The game rebuilt from its UCI moves (no stored PGN): legal moves only; null when the moves do not replay. */
export function rebuildPgn(row: GameExportRow, site: string): string | null {
  let chess: Chess;
  try {
    chess = new Chess(row.startingFen);
  } catch {
    return null;
  }
  const result = RESULT_OF[row.outcome ?? ""] ?? "*";
  // chess.js writes header values as given: make them safe here.
  const set = (k: string, v: string) => chess.setHeader(k, tagValue(v));
  set("Event", EVENT_OF[row.mode ?? ""] ?? "Replay Chess game");
  set("Site", site);
  set("Date", dateTag(row.startedAt));
  set("White", row.whiteName ?? "?");
  set("Black", row.blackName ?? "?");
  set("Result", result);
  set("TimeControl", row.initialTimeSeconds > 0 ? `${row.initialTimeSeconds}+${row.incrementSeconds}` : "-");
  if (row.whiteRating != null) set("WhiteElo", String(row.whiteRating));
  if (row.blackRating != null) set("BlackElo", String(row.blackRating));
  if (row.ecoCode) set("ECO", row.ecoCode);
  if (row.openingName) set("Opening", row.openingName);
  for (const uci of row.moves.trim() ? row.moves.trim().split(/\s+/) : []) {
    try {
      chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), ...(uci.length > 4 ? { promotion: uci[4] } : {}) });
    } catch {
      return null;
    }
  }
  return chess.pgn({ maxWidth: 80, newline: "\n" }).trim();
}

/** One game's PGN for the export (always ends with one newline). */
export function exportPgnOf(row: GameExportRow, siteOrigin: string): string {
  const site = reviewUrl(siteOrigin, row.ref);
  if (row.pgn && row.pgn.trim()) return `${withSiteTag(row.pgn, site)}\n`;
  const rebuilt = rebuildPgn(row, site);
  if (rebuilt) return `${rebuilt}\n`;
  // Moves that no longer replay (a corrupted legacy row): the header and a note, so the archive still lists the game.
  return `[Event "Replay Chess game"]\n[Site "${tagValue(site)}"]\n[Date "${dateTag(row.startedAt)}"]\n[White "${tagValue(row.whiteName ?? "?")}"]\n[Black "${tagValue(row.blackName ?? "?")}"]\n[Result "*"]\n\n{ The moves of this game could not be rebuilt. } *\n`;
}

/** games.pgn, page by page. */
export async function* gamesPgn(c: ExportReadContext): AsyncGenerator<string> {
  let after = "0";
  const limit = c.pageSize ?? EXPORT_PAGE;
  for (;;) {
    throwIfAborted(c.signal);
    const rows = (await c.db.query(gamesPageStatement(c.userId, after, limit))) as unknown as GameExportRow[];
    if (rows.length === 0) return;
    let chunk = "";
    for (const r of rows) {
      // Games are separated by one blank line.
      chunk += `${c.counts.games === 0 ? "" : "\n"}${exportPgnOf(r, c.siteOrigin)}`;
      c.counts.games++;
    }
    yield chunk;
    after = rows[rows.length - 1]!.id;
    if (rows.length < limit) return;
  }
}

// ── JSON entries ─────────────────────────────────────────────────────────────────────────────────────────────────
/** `{"exportVersion":1,"generatedAt":…,"<field>":[ items… ]}` streamed page by page. */
export async function* jsonArrayEntry(
  field: string,
  generatedAt: string,
  pages: AsyncGenerator<unknown[]>,
): AsyncGenerator<string> {
  yield `{\n  "exportVersion": 1,\n  "generatedAt": ${JSON.stringify(generatedAt)},\n  ${JSON.stringify(field)}: [`;
  let first = true;
  for await (const items of pages) {
    let chunk = "";
    for (const item of items) {
      chunk += `${first ? "\n    " : ",\n    "}${JSON.stringify(item)}`;
      first = false;
    }
    if (chunk) yield chunk;
  }
  yield `${first ? "" : "\n  "}]\n}\n`;
}

async function* keyset<R extends Row>(
  c: ExportReadContext,
  page: (after: string, limit: number) => ReturnType<typeof stmt>,
  map: (row: R) => unknown,
  count: (n: number) => void,
  limit = c.pageSize ?? EXPORT_PAGE,
): AsyncGenerator<unknown[]> {
  let after = "0";
  for (;;) {
    throwIfAborted(c.signal);
    const rows = (await c.db.query(page(after, limit))) as R[];
    if (rows.length === 0) return;
    count(rows.length);
    yield rows.map(map);
    after = String(rows[rows.length - 1]!.id);
    if (rows.length < limit) return;
  }
}

const judgementKey = (code: unknown) => (typeof code === "number" && code >= 1 && code <= JUDGEMENT_KEYS.length ? JUDGEMENT_KEYS[code - 1]! : null);
const sentences = (v: unknown): string[] =>
  Array.isArray(v) ? v.map((s) => (s && typeof s === "object" && typeof (s as { t?: unknown }).t === "string" ? (s as { t: string }).t : null)).filter((s): s is string => s !== null) : [];
const round1 = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? Math.round(n * 10) / 10 : null);

type ReviewRow = { id: string; ref: string; color: string; accuracy: number | null; phaseAccuracy: number[] | null; headline: string | null; content: unknown };

export function reviewOf(r: ReviewRow): unknown {
  const content = (r.content && typeof r.content === "object" ? r.content : {}) as { summary?: unknown; moments?: unknown; phaseLine?: unknown };
  const moments = Array.isArray(content.moments) ? content.moments : [];
  return {
    game: r.ref,
    color: r.color === "b" ? "black" : "white",
    accuracy: round1(r.accuracy),
    phaseAccuracy: (r.phaseAccuracy ?? []).map(round1),
    headline: r.headline,
    phases: typeof content.phaseLine === "string" ? content.phaseLine : null,
    summary: sentences(content.summary),
    moments: moments.map((m) => {
      const o = (m ?? {}) as { ply?: unknown; judgement?: unknown; bestUci?: unknown; playedUci?: unknown; why?: unknown };
      return {
        ply: typeof o.ply === "number" ? o.ply : null,
        judgement: judgementKey(o.judgement),
        best: typeof o.bestUci === "string" ? o.bestUci : null,
        played: typeof o.playedUci === "string" ? o.playedUci : null,
        why: sentences(o.why),
      };
    }),
  };
}

export function reviewsPage(userId: string, after: string, limit: number) {
  return stmt(
    `SELECT gp."gameId"::text AS id, g."referenceId" AS ref, gp.color, gp.accuracy, gp."phaseAccuracy", gp.headline, pr.content
       FROM game_players gp
       JOIN games g ON g.id = gp."gameId"
       LEFT JOIN player_reviews pr ON pr."gameId" = gp."gameId" AND pr.color = gp.color
      WHERE gp."userId" = $1::bigint AND gp."gameId" > $2::bigint AND g."analysisStatus" = 'DONE'
      ORDER BY gp."gameId" LIMIT $3`,
    [userId, after, limit],
  );
}

export function reviewsJson(c: ExportReadContext, generatedAt: string): AsyncGenerator<string> {
  return jsonArrayEntry("reviews", generatedAt, keyset<ReviewRow>(c, (a, l) => reviewsPage(c.userId, a, l), reviewOf, (n) => (c.counts.reviews += n)));
}

type MistakeRow = {
  id: string;
  ref: string;
  fen: string;
  solution: string;
  playedUci: string;
  judgement: string;
  themes: string[];
  primaryTheme: string;
  phase: string;
  moveNumber: number;
  occurrences: number;
  lastPlayedAt: string | null;
  hidden: boolean;
  cardState: string | null;
  cardDue: string | null;
  reps: number | null;
  lapses: number | null;
  lastReview: string | null;
  lastResults: { at: string; solved: boolean; grade: string | null }[] | null;
};

export function mistakesPage(userId: string, after: string, limit: number) {
  return stmt(
    `SELECT m.id::text AS id, m."referenceId" AS ref, m.fen, m.solution, m."playedUci", m.judgement::text AS judgement, m.themes,
            m."primaryTheme", m.phase::text AS phase, m."moveNumber", m.occurrences, ${iso(`m."lastPlayedAt"`)} AS "lastPlayedAt",
            (m."hiddenAt" IS NOT NULL) AS hidden, c.state::text AS "cardState", ${iso(`c.due`)} AS "cardDue", c.reps, c.lapses,
            ${iso(`c."lastReview"`)} AS "lastReview",
            (SELECT jsonb_agg(jsonb_build_object('at', ${iso(`a."reviewedAt"`)}, 'solved', a.solved, 'grade', a.grade::text) ORDER BY a."reviewedAt" DESC)
               FROM (SELECT ta."reviewedAt", ta.solved, ta.grade FROM training_attempts ta
                      WHERE c.id IS NOT NULL AND ta."cardId" = c.id ORDER BY ta."reviewedAt" DESC LIMIT 3) a) AS "lastResults"
       FROM mistakes m LEFT JOIN training_cards c ON c."mistakeId" = m.id
      WHERE m."userId" = $1::bigint AND m.id > $2::bigint
      ORDER BY m.id LIMIT $3`,
    [userId, after, limit],
  );
}

export function mistakeOf(r: MistakeRow): unknown {
  return {
    ref: r.ref,
    fen: r.fen,
    bestMove: r.solution,
    playedMove: r.playedUci,
    judgement: r.judgement.toLowerCase(),
    themes: r.themes,
    primaryTheme: r.primaryTheme,
    phase: r.phase.toLowerCase(),
    moveNumber: r.moveNumber,
    occurrences: r.occurrences,
    lastPlayedAt: r.lastPlayedAt,
    hidden: r.hidden,
    card: r.cardState ? { state: r.cardState.toLowerCase(), due: r.cardDue, reps: r.reps, lapses: r.lapses, lastReview: r.lastReview } : null,
    lastResults: (r.lastResults ?? []).map((a) => ({ at: a.at, solved: a.solved, grade: a.grade ? a.grade.toLowerCase() : null })),
  };
}

export function mistakeBankJson(c: ExportReadContext, generatedAt: string): AsyncGenerator<string> {
  return jsonArrayEntry("mistakes", generatedAt, keyset<MistakeRow>(c, (a, l) => mistakesPage(c.userId, a, l), mistakeOf, (n) => (c.counts.mistakes += n)));
}

type AttemptRow = { id: string; at: string; deck: string; kind: string; theme: string; solved: boolean; grade: string | null; card: string | null };

export function attemptsPage(userId: string, after: string, limit: number) {
  return stmt(
    `SELECT a.id::text AS id, ${iso(`a."reviewedAt"`)} AS at, a.deck::text AS deck, a.kind::text AS kind, a.theme, a.solved,
            a.grade::text AS grade, c."itemKey" AS card
       FROM training_attempts a LEFT JOIN training_cards c ON c.id = a."cardId"
      WHERE a."userId" = $1::bigint AND a.id > $2::bigint
      ORDER BY a.id LIMIT $3`,
    [userId, after, limit],
  );
}

export function attemptOf(r: AttemptRow): unknown {
  return {
    at: r.at,
    deck: r.deck.toLowerCase(),
    kind: r.kind.toLowerCase(),
    card: r.card,
    theme: r.theme,
    solved: r.solved,
    grade: r.grade ? r.grade.toLowerCase() : null,
  };
}

export function trainingHistoryJson(c: ExportReadContext, generatedAt: string): AsyncGenerator<string> {
  return jsonArrayEntry("reviews", generatedAt, keyset<AttemptRow>(c, (a, l) => attemptsPage(c.userId, a, l), attemptOf, (n) => (c.counts.attempts += n)));
}

type ThreadRow = {
  id: string;
  ref: string;
  kind: string;
  subjectKey: string;
  gameRef: string | null;
  createdAt: string;
  messages: { role: string; kind: string; text: string | null; sentences: unknown; at: string }[] | null;
};

export function coachPage(userId: string, after: string, limit: number) {
  // The worker never reads the coach tables' text columns (P7): export_coach_threads() (SECURITY DEFINER, migration
  // 20261202100400) returns this member's threads with their finished messages, only while their export is RUNNING.
  return stmt(
    `SELECT id::text AS id, ref, kind, "subjectKey", "gameRef", "createdAt", messages
       FROM export_coach_threads($1::bigint, $2::bigint, $3::int)`,
    [userId, after, limit],
  );
}

export function threadOf(r: ThreadRow): unknown {
  return {
    ref: r.ref,
    kind: r.kind.toLowerCase(),
    subject: r.subjectKey,
    game: r.gameRef,
    startedAt: r.createdAt,
    messages: (r.messages ?? []).map((m) => ({
      from: m.role === "USER" ? "you" : "coach",
      kind: m.kind.toLowerCase(),
      text: m.text ?? sentences(m.sentences).join(" "),
      at: m.at,
    })),
  };
}

export function coachJson(c: ExportReadContext, generatedAt: string): AsyncGenerator<string> {
  return jsonArrayEntry(
    "threads",
    generatedAt,
    keyset<ThreadRow>(c, (a, l) => coachPage(c.userId, a, l), threadOf, (n) => (c.counts.coachThreads += n), EXPORT_COACH_PAGE),
  );
}

// ── settings.json, profile.json ──────────────────────────────────────────────────────────────────────────────────
export function settingsStatement(userId: string) {
  return stmt(
    `SELECT u."timeZone", s.prefs, s."prefsVersion", s."emailOptIns", s."pushOptIns"
       FROM users u LEFT JOIN user_settings s ON s."userId" = u.id WHERE u.id = $1::bigint`,
    [userId],
  );
}

export async function settingsJson(c: ExportReadContext, generatedAt: string): Promise<string> {
  const [r] = await c.db.query(settingsStatement(c.userId));
  return `${JSON.stringify(
    {
      exportVersion: 1,
      generatedAt,
      timeZone: r?.timeZone ?? null,
      preferences: r?.prefs ?? {},
      preferencesVersion: r?.prefsVersion ?? 0,
      notifications: { emailOn: r?.emailOptIns ?? [], pushOn: r?.pushOptIns ?? [] },
    },
    null,
    2,
  )}\n`;
}

export function profileStatements(userId: string) {
  return [
    stmt(
      `SELECT u.name, u.username, u."displayName", u.bio, u."countryCode", u.visibility::text AS visibility, ${iso(`u."createdAt"`)} AS joined,
              u."timeZone", u.plan, u."planInterval", u."subscriptionStatus", ${iso(`u."currentPeriodEnd"`)} AS "currentPeriodEnd",
              u."cancelAtPeriodEnd", ${iso(`u."trialEndsAt"`)} AS "trialEndsAt", ${iso(`u."membershipEndedAt"`)} AS "membershipEndedAt"
         FROM users u WHERE u.id = $1::bigint`,
      [userId],
    ),
    stmt(
      `SELECT provider::text AS provider, username, ${iso(`"linkedAt"`)} AS "linkedAt" FROM linked_accounts WHERE "userId" = $1::bigint ORDER BY "linkedAt"`,
      [userId],
    ),
  ];
}

export async function profileJson(c: ExportReadContext, generatedAt: string): Promise<string> {
  const [users, links] = await c.db.batch(profileStatements(c.userId));
  const u = users?.[0];
  return `${JSON.stringify(
    {
      exportVersion: 1,
      generatedAt,
      name: u?.name ?? null,
      username: u?.username ?? null,
      displayName: u?.displayName ?? null,
      bio: u?.bio ?? null,
      country: u?.countryCode ?? null,
      visibility: typeof u?.visibility === "string" ? u.visibility.toLowerCase() : null,
      joined: u?.joined ?? null,
      timeZone: u?.timeZone ?? null,
      linkedAccounts: (links ?? []).map((l) => ({ provider: String(l.provider).toLowerCase(), username: l.username, linkedAt: l.linkedAt })),
      membership: {
        plan: u?.plan ?? null,
        interval: u?.planInterval ?? null,
        status: u?.subscriptionStatus ?? null,
        currentPeriodEnd: u?.currentPeriodEnd ?? null,
        cancelAtPeriodEnd: u?.cancelAtPeriodEnd ?? false,
        trialEndsAt: u?.trialEndsAt ?? null,
        endedAt: u?.membershipEndedAt ?? null,
      },
    },
    null,
    2,
  )}\n`;
}

export function readmeText(generatedAt: string, username: string | null): string {
  return [
    "Your ReplayChess data",
    "=====================",
    "",
    `Exported ${generatedAt.slice(0, 10)}${username ? ` for @${username}` : ""}.`,
    "",
    "games.pgn              Every game you played on ReplayChess or imported from Chess.com and Lichess, in PGN.",
    "                       Each game's Site tag links to its review on ReplayChess.",
    "reviews.json           Your game reviews: accuracy, the summary and the key moments of each analysed game.",
    "mistake-bank.json      Your Mistake Bank: each position, the best move, the move you played, its themes and",
    "                       your training card with your last results.",
    "training-history.json  Every training review you did: when, which card, solved or not, and your grade.",
    "coach.json             Your conversations with the coach.",
    "settings.json          Your preferences and notification choices.",
    "profile.json           Your profile, linked account usernames and a membership summary.",
    "",
    "To import your games into another chess program, open games.pgn there (most programs accept PGN files:",
    "Lichess Study > Import PGN, ChessBase, Scid, Chess.com Analysis > Load PGN).",
    "",
    "The JSON files are UTF-8; times are UTC (ISO 8601).",
    "",
  ].join("\n");
}
