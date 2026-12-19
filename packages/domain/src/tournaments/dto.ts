// Tournament DTOs (phase-12 plan §7.2, D12-8, D12-9, D12-13; interface check §3): the SQL fragments every tournament
// read shares and the pure mappers from their rows to the wire shapes of `@repo/contracts/http/tournaments`. Used by
// the web's DAL (`WEB/lib/data/tournaments.ts`), the join / lifecycle transactions of this directory and the admin
// reads. Never imported by client code (it builds Prisma SQL).
//
// Rules every mapper keeps:
// - A participant or host row survives an account deletion with `userId` NULL (P10 C3): the person is then
//   `{ ref: null, username: null, displayName: <snapshot> ?? "Deleted player" }`, never an error.
// - No public DTO carries the invite code (D12-8); the invite code is read only by the viewer-scoped reads.
// - Rows are JSON-safe (ids as text, instants as epoch ms) so the Data Cache can hold them; `phase` is derived from the
//   instants at response time with the caller's clock (`ctx.now`, so `x-rc-now` drives it in tests).
import type {
  ClockSpec,
  PersonLite,
  PositionView,
  StandingRow,
  TopBoardView,
  TournamentCard,
  TournamentDetail,
} from "@repo/contracts/http/tournaments";
import { Prisma } from "@repo/db";
import { scoringOrDefault } from "@repo/db/json";
import { clockSpecOf, DELETED_PLAYER_NAME } from "./limits";
import { derivePhase, type TournamentStatus } from "./phase";

// ── Small helpers ───────────────────────────────────────────────────────────────────────────────────────────────────
/** An epoch-ms column (`(extract(epoch FROM x) * 1000)::float8`) as a number, or null. */
export function msOf(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : v instanceof Date ? v.getTime() : Number.NaN;
  return Number.isFinite(n) ? Math.round(n) : null;
}

/** ISO-8601 UTC of an epoch-ms value. */
export function isoOf(ms: number): string {
  return new Date(ms).toISOString();
}

export function isoOrNull(v: unknown): string | null {
  const m = msOf(v);
  return m === null ? null : isoOf(m);
}

/** `(extract(epoch FROM <expr>) * 1000)::float8`: a timestamp(3) column (stored UTC) as epoch ms. */
export function epochMs(expr: string): Prisma.Sql {
  return Prisma.raw(`(extract(epoch FROM ${expr}) * 1000)::float8`);
}

/** A JS instant as the naive UTC `timestamp(3)` the columns hold. */
export function utcTs(d: Date): Prisma.Sql {
  return Prisma.sql`(${d.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
}

const int = (v: unknown, fallback = 0): number => {
  const n = typeof v === "number" ? v : typeof v === "string" || typeof v === "bigint" ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
};
const intOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : int(v));

/** The display side to move of a FEN ("w" when the field is missing or odd). */
export function sideToMoveOf(fen: string): "w" | "b" {
  return fen.trim().split(/\s+/)[1] === "b" ? "b" : "w";
}

// ── People ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/**
 * What a person column set holds (users LEFT JOIN, so every user field may be null for a deleted account):
 * `ref` users.referenceId, `username` (P10), `udn` users.displayName (P10), `name` users.name (Clerk), `snap` the
 * participant's displayName snapshot, `avatar` users.avatarUrl (P10 upload), `picture` users.profilePictureUrl (Clerk),
 * `rating` the seed rating (ratingAtJoin) or null.
 */
export interface PersonSource {
  ref: string | null;
  username: string | null;
  udn: string | null;
  name: string | null;
  snap: string | null;
  avatar: string | null;
  picture: string | null;
  rating: number | null;
}

const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;
const REF_RE = /^c[a-z0-9]{20,31}$/;

/** A person's JSON object in SQL (`json_build_object`), for json_agg reads. `u` users alias, `p` participant alias. */
export function personJsonSql(u: string, p: string | null): Prisma.Sql {
  const snap = p ? `${p}."displayName"` : "NULL::text";
  const rating = p ? `${p}."ratingAtJoin"` : "NULL::int";
  return Prisma.raw(
    `json_build_object('ref', ${u}."referenceId", 'username', ${u}.username, 'udn', ${u}."displayName", 'name', ${u}.name,` +
      ` 'snap', ${snap}, 'avatar', ${u}."avatarUrl", 'picture', ${u}."profilePictureUrl", 'rating', ${rating})`,
  );
}

/** The same person as flat columns with a prefix (`<prefix>Ref`, …), for row reads. */
export function personColumnsSql(u: string, p: string | null, prefix: string): Prisma.Sql {
  const snap = p ? `${p}."displayName"` : "NULL::text";
  const rating = p ? `${p}."ratingAtJoin"` : "NULL::int";
  return Prisma.raw(
    `${u}."referenceId" AS "${prefix}Ref", ${u}.username AS "${prefix}Username", ${u}."displayName" AS "${prefix}Udn",` +
      ` ${u}.name AS "${prefix}Name", ${snap} AS "${prefix}Snap", ${u}."avatarUrl" AS "${prefix}Avatar",` +
      ` ${u}."profilePictureUrl" AS "${prefix}Picture", ${rating} AS "${prefix}Rating"`,
  );
}

/** Reads the prefixed person columns of a row. */
export function personFromRow(row: Record<string, unknown>, prefix: string): PersonSource {
  const s = (k: string) => {
    const v = row[`${prefix}${k}`];
    return typeof v === "string" ? v : null;
  };
  return {
    ref: s("Ref"),
    username: s("Username"),
    udn: s("Udn"),
    name: s("Name"),
    snap: s("Snap"),
    avatar: s("Avatar"),
    picture: s("Picture"),
    rating: intOrNull(row[`${prefix}Rating`]),
  };
}

function clip(s: string, n: number): string {
  return s.length <= n ? s : s.slice(0, n);
}

/** Up to two initials of a display name ("vera_b" → "VB", "Magnus Carlsen" → "MC"); "?" when nothing usable. */
export function initialsOf(name: string): string {
  const words = name
    .split(/[\s_.-]+/)
    .map((w) => w.replace(/[^\p{L}\p{N}]/gu, ""))
    .filter(Boolean);
  if (words.length === 0) return "?";
  const first = [...words[0]!][0] ?? "";
  const second = words.length > 1 ? ([...words[words.length - 1]!][0] ?? "") : ([...words[0]!][1] ?? "");
  const out = `${first}${second}`.toUpperCase();
  return clip(out || "?", 3);
}

function httpUrl(v: string | null): string | null {
  if (!v || v.length > 500) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? v : null;
  } catch {
    return null;
  }
}

/**
 * `PersonLite` of a person row. A deleted account (`ref` NULL) shows the participant's snapshot or "Deleted player";
 * a live account shows its P10 display name, else its Clerk name, else the snapshot.
 */
export function personLite(src: PersonSource): PersonLite {
  const ref = src.ref && REF_RE.test(src.ref) ? src.ref : null;
  const live = ref !== null;
  const raw = live
    ? src.udn?.trim() || src.name?.trim() || src.snap?.trim() || DELETED_PLAYER_NAME
    : src.snap?.trim() || DELETED_PLAYER_NAME;
  const displayName = clip(raw, 40);
  return {
    ref,
    username: live && src.username && USERNAME_RE.test(src.username) ? src.username : null,
    displayName,
    initials: initialsOf(displayName),
    avatarUrl: live ? httpUrl(src.avatar) ?? httpUrl(src.picture) : null,
    rating: src.rating === null ? null : Math.round(src.rating),
  };
}

/** The name a finalize freezes for a participant (≤ 40): the live display name, else the stored snapshot. */
export function snapshotNameOf(src: Pick<PersonSource, "udn" | "name" | "snap" | "ref">): string {
  return personLite({ ...src, username: null, avatar: null, picture: null, rating: null }).displayName;
}

// ── Clock, positions, scoring ───────────────────────────────────────────────────────────────────────────────────────
export function clockOf(initialSeconds: number, incrementSeconds: number): ClockSpec {
  const c = clockSpecOf({ initialSeconds, incrementSeconds });
  return { initialSeconds: c.initialSeconds, incrementSeconds: c.incrementSeconds, label: clip(c.label, 16), pool: c.pool };
}

export interface PositionSource {
  order: number;
  fen: string;
  label: string;
  note: string | null;
}

export function positionView(p: PositionSource): PositionView {
  return {
    order: int(p.order),
    label: clip(p.label, 80),
    fen: p.fen,
    sideToMove: sideToMoveOf(p.fen),
    note: p.note === null || p.note === undefined ? null : clip(p.note, 200),
  };
}

// ── Cards ───────────────────────────────────────────────────────────────────────────────────────────────────────────
/** A tournament row as every card read selects it (JSON-safe; see CARD_COLUMNS_SQL). */
export interface CardRow {
  id: string;
  ref: string;
  slug: string;
  name: string;
  description: string;
  status: TournamentStatus;
  visibility: "PUBLIC" | "INVITE";
  initialSeconds: number;
  incrementSeconds: number;
  durationMinutes: number;
  cap: number | null;
  players: number;
  startsAtMs: number;
  lobbyOpensAtMs: number | null;
  endsAtMs: number | null;
  lateJoinUntilMs: number | null;
  completedAtMs: number | null;
  startedAtMs: number | null;
  scoring: unknown;
  liveGames: number;
  positionsCount: number;
  p0Order: number | null;
  p0Fen: string | null;
  p0Label: string | null;
  p0Note: string | null;
  topAvatars: PersonSource[] | null;
}

const RANK_ORDER = `p.score DESC, p."gamesPlayed" ASC, p."joinOrder" ASC`;

/**
 * The card columns of tournament alias `t` (one statement with the list, the invite read and TOU-13): position 0, the
 * live-game count (`games_tournament_live_idx`), the positions count (`tournament_positions_pkey`) and the top five by
 * rank (`tournament_participants_rank_idx`).
 */
export const CARD_COLUMNS_SQL = Prisma.sql`
  t.id::text AS id, t."referenceId" AS ref, t.slug, t.name, t.description, t.status::text AS status,
  t.visibility::text AS visibility, t."initialTimeSeconds" AS "initialSeconds", t."incrementSeconds" AS "incrementSeconds",
  t."durationMinutes", t."maxParticipants" AS cap, t."participantCount" AS players,
  ${epochMs('t."scheduledStartAt"')} AS "startsAtMs", ${epochMs('t."lobbyOpensAt"')} AS "lobbyOpensAtMs",
  ${epochMs('t."endsAt"')} AS "endsAtMs", ${epochMs('t."lateJoinUntil"')} AS "lateJoinUntilMs",
  ${epochMs('t."completedAt"')} AS "completedAtMs", ${epochMs('t."startedAt"')} AS "startedAtMs", t.scoring,
  (SELECT count(*)::int FROM games lg WHERE lg."tournamentId" = t.id AND lg.status = 'IN_PROGRESS') AS "liveGames",
  (SELECT count(*)::int FROM tournament_positions pc WHERE pc."tournamentId" = t.id) AS "positionsCount",
  p0."order" AS "p0Order", p0.fen AS "p0Fen", p0.label AS "p0Label", p0.note AS "p0Note",
  (SELECT json_agg(${personJsonSql("u", "p")} ORDER BY ${Prisma.raw(RANK_ORDER)})
     FROM (SELECT * FROM tournament_participants p WHERE p."tournamentId" = t.id AND p."withdrawnAt" IS NULL
            ORDER BY ${Prisma.raw(RANK_ORDER)} LIMIT 5) p
     LEFT JOIN users u ON u.id = p."userId") AS "topAvatars"`;

/** The FROM part every card read needs after `FROM tournaments t`. */
export const CARD_JOIN_SQL = Prisma.sql`
  LEFT JOIN LATERAL (SELECT "order", fen, label, note FROM tournament_positions
                      WHERE "tournamentId" = t.id ORDER BY "order" LIMIT 1) p0 ON true`;

/** Normalises one raw card row (driver values) into a JSON-safe CardRow. */
export function cardRowOf(r: Record<string, unknown>): CardRow {
  const avatars = Array.isArray(r.topAvatars) ? (r.topAvatars as Record<string, unknown>[]) : null;
  return {
    id: String(r.id),
    ref: String(r.ref),
    slug: String(r.slug),
    name: String(r.name ?? ""),
    description: String(r.description ?? ""),
    status: String(r.status) as TournamentStatus,
    visibility: r.visibility === "INVITE" ? "INVITE" : "PUBLIC",
    initialSeconds: int(r.initialSeconds),
    incrementSeconds: int(r.incrementSeconds),
    durationMinutes: int(r.durationMinutes),
    cap: intOrNull(r.cap),
    players: int(r.players),
    startsAtMs: msOf(r.startsAtMs) ?? 0,
    lobbyOpensAtMs: msOf(r.lobbyOpensAtMs),
    endsAtMs: msOf(r.endsAtMs),
    lateJoinUntilMs: msOf(r.lateJoinUntilMs),
    completedAtMs: msOf(r.completedAtMs),
    startedAtMs: msOf(r.startedAtMs),
    scoring: r.scoring ?? null,
    liveGames: int(r.liveGames),
    positionsCount: int(r.positionsCount),
    p0Order: intOrNull(r.p0Order),
    p0Fen: typeof r.p0Fen === "string" ? r.p0Fen : null,
    p0Label: typeof r.p0Label === "string" ? r.p0Label : null,
    p0Note: typeof r.p0Note === "string" ? r.p0Note : null,
    topAvatars: avatars
      ? avatars.map((a) => ({
          ref: typeof a.ref === "string" ? a.ref : null,
          username: typeof a.username === "string" ? a.username : null,
          udn: typeof a.udn === "string" ? a.udn : null,
          name: typeof a.name === "string" ? a.name : null,
          snap: typeof a.snap === "string" ? a.snap : null,
          avatar: typeof a.avatar === "string" ? a.avatar : null,
          picture: typeof a.picture === "string" ? a.picture : null,
          rating: intOrNull(a.rating),
        }))
      : null,
  };
}

/** The phase input of a card row. */
export function phaseInputOf(r: Pick<CardRow, "status" | "lobbyOpensAtMs" | "endsAtMs" | "startsAtMs">) {
  return { status: r.status, lobbyOpensAt: r.lobbyOpensAtMs, endsAt: r.endsAtMs, startsAt: r.startsAtMs };
}

/** `TournamentCard` (the same bytes for every viewer at one instant). */
export function tournamentCard(r: CardRow, now: Date | number): TournamentCard {
  const scoring = scoringOrDefault(r.scoring);
  const source: PositionSource = {
    order: r.p0Order ?? 0,
    fen: r.p0Fen ?? "",
    label: r.p0Label ?? "",
    note: r.p0Note,
  };
  return {
    ref: r.ref,
    slug: r.slug,
    name: clip(r.name, 100),
    description: clip(r.description, 280),
    clock: clockOf(r.initialSeconds, r.incrementSeconds),
    durationMinutes: r.durationMinutes,
    source: positionView(source),
    positionsCount: Math.max(1, Math.min(10, r.positionsCount)),
    players: r.players,
    cap: r.cap,
    liveGames: r.liveGames,
    phase: derivePhase(phaseInputOf(r), now),
    startsAt: isoOf(r.startsAtMs),
    lobbyOpensAt: isoOf(r.lobbyOpensAtMs ?? r.startsAtMs - 60 * 60_000),
    endsAt: r.endsAtMs === null ? null : isoOf(r.endsAtMs),
    lateJoinUntil: r.lateJoinUntilMs === null ? null : isoOf(r.lateJoinUntilMs),
    finishedAt: r.completedAtMs === null ? null : isoOf(r.completedAtMs),
    scoring: { win: 2, draw: 1, fire: scoring.fire },
    topAvatars: (r.topAvatars ?? []).slice(0, 5).map(personLite),
    visibility: r.visibility === "INVITE" ? "invite" : "public",
  };
}

/** The detail extension of a card (TOU-2). */
export function tournamentDetail(
  r: CardRow,
  extra: { host: PersonSource | null; positions: PositionSource[]; cancelledReason: string | null },
  now: Date | number,
): TournamentDetail {
  const card = tournamentCard(r, now);
  const positions = extra.positions.length ? extra.positions.slice(0, 10).map(positionView) : [card.source];
  return {
    ...card,
    host: extra.host ? personLite(extra.host) : null,
    positions,
    startedAt: r.startedAtMs === null ? null : isoOf(r.startedAtMs),
    cancelledReason: extra.cancelledReason === null ? null : clip(extra.cancelledReason, 200),
  };
}

// ── Standings rows ──────────────────────────────────────────────────────────────────────────────────────────────────
/** A participant's standings columns (SQL aliases of `standingColumnsSql`). */
export interface StandingSource {
  rank: number;
  games: number;
  score: number;
  w: number;
  d: number;
  l: number;
  streak: number;
  fire: boolean;
  person: PersonSource;
}

/** The standings columns of participant alias `p` and its user alias `u` (person prefix `pl`). */
export function standingColumnsSql(p: string, u: string): Prisma.Sql {
  return Prisma.sql`${Prisma.raw(
    `${p}."gamesPlayed" AS games, ${p}.score, ${p}.wins AS w, ${p}.draws AS d, ${p}.losses AS l, ${p}.streak, ${p}.fire`,
  )}, ${personColumnsSql(u, p, "pl")}`;
}

export function standingSourceOf(r: Record<string, unknown>): StandingSource {
  return {
    rank: int(r.rank, 1),
    games: int(r.games),
    score: int(r.score),
    w: int(r.w),
    d: int(r.d),
    l: int(r.l),
    streak: int(r.streak),
    fire: r.fire === true,
    person: personFromRow(r, "pl"),
  };
}

/** `StandingRow` (prevRank null: snapshots never carry it; the socket mirror's deltas do). */
export function standingRow(s: StandingSource, prevRank: number | null = null): StandingRow {
  return {
    rank: Math.max(1, s.rank),
    prevRank,
    player: personLite(s.person),
    games: Math.max(0, s.games),
    score: Math.max(0, s.score),
    w: Math.max(0, s.w),
    d: Math.max(0, s.d),
    l: Math.max(0, s.l),
    streak: Math.max(0, s.streak),
    fire: s.fire,
  };
}

// ── Top board ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** The last UCI move of a space-separated move list as `[from, to]`, or null. */
export function lastMoveOf(tail: string | null | undefined): [string, string] | null {
  const last = (tail ?? "").trim().split(/\s+/).pop() ?? "";
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(last)) return null;
  return [last.slice(0, 2), last.slice(2, 4)];
}

export interface TopBoardSource {
  gameRef: string;
  fen: string;
  tail: string | null;
  plyCount: number;
  startPly: number;
  whiteTimeMs: number | null;
  blackTimeMs: number | null;
  clockRunning: string | null;
  lastMoveAtMs: number | null;
  white: StandingSource & { rankOrNull: number | null };
  black: StandingSource & { rankOrNull: number | null };
}

export function topBoardView(s: TopBoardSource): TopBoardView {
  const side = (x: TopBoardSource["white"]) => ({
    ...personLite(x.person),
    rank: x.rankOrNull,
    score: Math.max(0, x.score),
    fire: x.fire,
  });
  const run: "w" | "b" | null = s.clockRunning === "w" || s.clockRunning === "b" ? s.clockRunning : null;
  const clocks =
    s.whiteTimeMs === null || s.blackTimeMs === null
      ? null
      : { w: Math.max(0, s.whiteTimeMs), b: Math.max(0, s.blackTimeMs), run, at: s.lastMoveAtMs ?? 0 };
  return {
    gameRef: s.gameRef,
    moveNo: Math.floor((s.startPly + s.plyCount) / 2) + 1,
    fen: s.fen,
    lastMove: lastMoveOf(s.tail),
    clocks,
    white: side(s.white),
    black: side(s.black),
    gamesPlayed: { w: Math.max(0, s.white.games), b: Math.max(0, s.black.games) },
  };
}

/** Keys no public tournament DTO may contain (D12-8; asserted by dto.test.ts and the contract tests). */
export const PUBLIC_FORBIDDEN_KEYS = ["inviteCode", "hostUserId", "createdByUserId", "finalStandings"] as const;

/** True when `value` (any depth) has a key named like a forbidden one. */
export function hasForbiddenKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasForbiddenKey);
  if (!value || typeof value !== "object") return false;
  for (const [k, v] of Object.entries(value)) {
    if ((PUBLIC_FORBIDDEN_KEYS as readonly string[]).includes(k)) return true;
    if (hasForbiddenKey(v)) return true;
  }
  return false;
}
