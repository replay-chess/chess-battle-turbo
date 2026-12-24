// The socket's direct participant read (phase-12 plan §8.5 "Load"; D12-4, D12-11): ONE statement that returns an
// arena's `standingsVersion` and every participant who has not withdrawn (≤ 256 rows × ≈ 80 B), for the socket's
// standings mirror. Runs as `replay_realtime` (scripts/roles/socket.p12.sql grants the arena columns and
// users.username; roles.sql the participant table and the public user columns). At most once per arena per process
// (the T−5 timer, the start, or the boot of an ACTIVE arena), plus a reload after a version gap or a lost finish
// response, and one single-participant read (`userRef`) when a searcher the mirror does not know arrives (a lost
// `tournament:player_joined` emit).
//
// A participant whose account was deleted keeps the row with `userId` NULL (P10 C3): `userRef` is null and the
// display name is the row's snapshot (or DELETED_PLAYER_NAME, the caller's constant). Such rows still rank.
import { Prisma } from "#generated";
import type { SqlClient } from "../live/types";

export interface ParticipantRecord {
  /** tournament_participants.id (the mirror's key: unique even for deleted players). */
  participantId: bigint;
  /** null: the account was deleted (the row is kept, anonymised). */
  userId: bigint | null;
  userRef: string | null;
  username: string | null;
  /** users.name (null when deleted). */
  name: string | null;
  /** tournament_participants."displayName" (the snapshot P10/finalize writes). */
  displayName: string | null;
  avatarUrl: string | null;
  /** The pool rating at join (the seed). */
  ratingAtJoin: number | null;
  joinOrder: number | null;
  score: number;
  games: number;
  w: number;
  d: number;
  l: number;
  streak: number;
  fire: boolean;
  whiteCount: number;
  blackCount: number;
  lastOpponentRef: string | null;
}

export interface ParticipantsLoad {
  /** null: no such tournament. */
  version: number | null;
  participantCount: number;
  rows: ParticipantRecord[];
  /** fix-r16 item 1: an invite-only arena (only participants and admins may watch its room). */
  inviteOnly?: boolean;
}

/** The statement (exported for EXPLAIN and the tests). `userRef` narrows it to one participant. */
export function loadParticipantsSql(tournamentId: bigint, userRef?: string): Prisma.Sql {
  const one = userRef === undefined ? Prisma.empty : Prisma.sql` AND u."referenceId" = ${userRef}`;
  return Prisma.sql`
    SELECT t."standingsVersion" AS version, t."participantCount" AS "participantCount", (t.visibility = 'INVITE') AS "inviteOnly",
           (SELECT json_agg(json_build_object(
                     'pid', p.id::text, 'userId', p."userId"::text, 'ref', u."referenceId", 'username', u.username,
                     'name', u.name, 'displayName', p."displayName", 'avatar', u."profilePictureUrl",
                     'rating', p."ratingAtJoin", 'joinOrder', p."joinOrder", 'score', p.score, 'games', p."gamesPlayed",
                     'w', p.wins, 'd', p.draws, 'l', p.losses, 'streak', p.streak, 'fire', p.fire,
                     'whiteCount', p."whiteCount", 'blackCount', p."blackCount", 'lastOpponentRef', o."referenceId")
                   ORDER BY p.id)
              FROM tournament_participants p
              LEFT JOIN users u ON u.id = p."userId"
              LEFT JOIN users o ON o.id = p."lastOpponentId"
             WHERE p."tournamentId" = t.id AND p."withdrawnAt" IS NULL${one}) AS rows
      FROM tournaments t
     WHERE t.id = ${tournamentId}`;
}

function int(v: unknown): number {
  const n = typeof v === "number" ? v : typeof v === "string" || typeof v === "bigint" ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

function big(v: unknown): bigint | null {
  if (typeof v === "bigint") return v;
  if (typeof v === "string" && /^\d{1,20}$/.test(v)) return BigInt(v);
  if (typeof v === "number" && Number.isInteger(v)) return BigInt(v);
  return null;
}

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

function record(j: Record<string, unknown>): ParticipantRecord | null {
  const participantId = big(j.pid);
  if (participantId === null) return null;
  return {
    participantId,
    userId: big(j.userId),
    userRef: str(j.ref),
    username: str(j.username),
    name: str(j.name),
    displayName: str(j.displayName),
    avatarUrl: str(j.avatar),
    ratingAtJoin: j.rating == null ? null : int(j.rating),
    joinOrder: j.joinOrder == null ? null : int(j.joinOrder),
    score: int(j.score),
    games: int(j.games),
    w: int(j.w),
    d: int(j.d),
    l: int(j.l),
    streak: int(j.streak),
    fire: j.fire === true,
    whiteCount: int(j.whiteCount),
    blackCount: int(j.blackCount),
    lastOpponentRef: str(j.lastOpponentRef),
  };
}

/** Every non-withdrawn participant of an arena and its `standingsVersion`, in one statement. */
export async function loadParticipants(db: SqlClient, tournamentId: bigint): Promise<ParticipantsLoad> {
  return run(db, loadParticipantsSql(tournamentId));
}

/** One participant (by the member's ref) and the arena's version; `rows` is empty when they are not a participant. */
export async function loadParticipant(db: SqlClient, tournamentId: bigint, userRef: string): Promise<ParticipantsLoad> {
  return run(db, loadParticipantsSql(tournamentId, userRef));
}

async function run(db: SqlClient, sql: Prisma.Sql): Promise<ParticipantsLoad> {
  const out = await db.$queryRaw<{ version: number; participantCount: number; rows: unknown; inviteOnly: boolean | null }[]>(sql);
  const row = out[0];
  if (!row) return { version: null, participantCount: 0, rows: [], inviteOnly: false };
  const raw = typeof row.rows === "string" ? (JSON.parse(row.rows) as unknown) : row.rows;
  const rows = Array.isArray(raw)
    ? raw.flatMap((j) => (j && typeof j === "object" ? [record(j as Record<string, unknown>)] : [])).filter((r): r is ParticipantRecord => r !== null)
    : [];
  return { version: int(row.version), participantCount: int(row.participantCount), rows, inviteOnly: row.inviteOnly === true };
}
