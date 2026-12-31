// Admin tournament reads (phase-12 plan §7.3 ADM-8a, ADM-8c, §4.13, §4.14): every visibility and status, the edit
// form's model with its `version` (`updatedAt` epoch ms, the If-Match value of ADM-8d). Admin-only callers (the route
// wrapper checked the DB role). One statement each. Only engine tournaments (slug set) are listed: legacy rows are run
// from the legacy admin pages until backfill B7 gives them a slug (D-A, D-E).
import type { AdminTournamentDetail, AdminTournamentRow } from "@repo/contracts/http/admin";
import { tournamentPath } from "@repo/contracts/http/tournaments";
import { decodeCursor, encodeCursor } from "@repo/contracts/http/cursor";
import { Prisma } from "@repo/db";
import type { SqlClient } from "@repo/db/live";
import { epochMs, isoOf, msOf, personColumnsSql, personFromRow, personLite, utcTs } from "@repo/domain/tournaments/dto";
import { tournamentClockKey, clockSpecOf, LOBBY_OPENS_BEFORE_MS } from "@repo/domain/tournaments/limits";
import { adminPhase, derivePhase, type AdminPhase, type TournamentStatus } from "@repo/domain/tournaments/phase";
import { ApiError } from "@/lib/api/api-error";
import { inviteUrlFor } from "@/lib/data/tournaments";
import { appUrl } from "@/lib/site-url";

/** The SQL condition of one admin phase (derivePhase's rules on the stored columns at `now`). */
export function adminPhaseSql(phase: AdminPhase, now: Date): Prisma.Sql {
  const opens = Prisma.sql`COALESCE(t."lobbyOpensAt", t."scheduledStartAt" - interval '${Prisma.raw(String(LOBBY_OPENS_BEFORE_MS / 60_000))} minutes')`;
  switch (phase) {
    case "scheduled":
      return Prisma.sql`t.status = 'LOBBY' AND ${utcTs(now)} < ${opens}`;
    case "lobby":
      return Prisma.sql`t.status = 'LOBBY' AND ${utcTs(now)} >= ${opens}`;
    case "live":
      return Prisma.sql`t.status = 'ACTIVE'`;
    case "completed":
      return Prisma.sql`t.status = 'COMPLETED'`;
    default:
      return Prisma.sql`t.status = 'CANCELLED'`;
  }
}

const ROW_COLUMNS = Prisma.sql`
  t.id::text AS id, t."referenceId" AS ref, t.slug, t.name, t.description, t.status::text AS status,
  t.visibility::text AS visibility, t."inviteCode", t."initialTimeSeconds" AS "initialSeconds", t."incrementSeconds",
  t."durationMinutes", t."maxParticipants" AS cap, t."participantCount" AS players, t."cancelledReason",
  ${epochMs('t."scheduledStartAt"')} AS "startsAtMs", ${epochMs('t."lobbyOpensAt"')} AS "lobbyOpensAtMs",
  ${epochMs('t."endsAt"')} AS "endsAtMs", ${epochMs('t."startedAt"')} AS "startedAtMs",
  floor(extract(epoch FROM t."updatedAt") * 1000)::float8 AS version`;

export function adminListSql(phase: AdminPhase | null, after: [number, string] | null, limit: number, now: Date): Prisma.Sql {
  return Prisma.sql`
    SELECT ${ROW_COLUMNS}, count(*) OVER ()::int AS total
      FROM tournaments t
     WHERE t.slug IS NOT NULL ${phase ? Prisma.sql`AND ${adminPhaseSql(phase, now)}` : Prisma.empty}
       ${after ? Prisma.sql`AND (t."scheduledStartAt", t.id) < (${utcTs(new Date(after[0]))}, ${BigInt(after[1])}::bigint)` : Prisma.empty}
     ORDER BY t."scheduledStartAt" DESC, t.id DESC
     LIMIT ${limit + 1}`;
}

function phaseOf(r: Record<string, unknown>, now: Date): AdminPhase {
  return adminPhase(
    derivePhase(
      { status: String(r.status) as TournamentStatus, lobbyOpensAt: msOf(r.lobbyOpensAtMs), endsAt: msOf(r.endsAtMs), startsAt: msOf(r.startsAtMs) },
      now,
    ),
  );
}

function urls(r: Record<string, unknown>, adminId: bigint) {
  const slug = String(r.slug);
  const url = appUrl(tournamentPath(slug));
  const invite = inviteUrlFor({
    tournamentId: BigInt(String(r.id)),
    inviteCode: typeof r.inviteCode === "string" ? r.inviteCode : null,
    userId: adminId,
    allowed: true,
  });
  return { url, inviteUrl: invite ?? url };
}

function clockLabel(r: Record<string, unknown>): string {
  return clockSpecOf({ initialSeconds: Number(r.initialSeconds), incrementSeconds: Number(r.incrementSeconds) }).label.slice(0, 16);
}

/** ADM-8a: a page of every tournament (newest start first), `total` on page 1. */
export async function listAdminTournaments(
  db: SqlClient,
  input: { phase: AdminPhase | null; cursor: string | null; limit: number; now: Date; adminId: bigint },
): Promise<{ rows: AdminTournamentRow[]; nextCursor: string | null; total: number | undefined }> {
  let after: [number, string] | null = null;
  if (input.cursor) {
    const parts = decodeCursor<[number, string]>(input.cursor, 2);
    if (!parts || typeof parts[0] !== "number" || typeof parts[1] !== "string" || !/^\d{1,20}$/.test(parts[1])) {
      throw new ApiError("validation_failed", { fields: { cursor: "Invalid cursor" } });
    }
    after = parts;
  }
  const raw = await db.$queryRaw<Record<string, unknown>[]>(adminListSql(input.phase, after, input.limit, input.now));
  const more = raw.length > input.limit;
  const page = raw.slice(0, input.limit);
  const rows = page.map((r) => {
    const { inviteUrl } = urls(r, input.adminId);
    return {
      ref: String(r.ref),
      slug: String(r.slug),
      name: String(r.name).slice(0, 100),
      phase: phaseOf(r, input.now),
      startsAt: isoOf(msOf(r.startsAtMs) ?? 0),
      players: Number(r.players ?? 0),
      cap: r.cap === null || r.cap === undefined ? null : Number(r.cap),
      clockLabel: clockLabel(r),
      visibility: r.visibility === "INVITE" ? ("invite" as const) : ("public" as const),
      inviteUrl,
      version: Number(r.version),
    };
  });
  const last = page[page.length - 1];
  return {
    rows,
    nextCursor: more && last ? encodeCursor([msOf(last.startsAtMs) ?? 0, String(last.id)]) : null,
    total: input.cursor ? undefined : Number(raw[0]?.total ?? 0),
  };
}

export function adminDetailSql(slug: string): Prisma.Sql {
  return Prisma.sql`
    SELECT ${ROW_COLUMNS}, t."hostUserId",
           (SELECT json_agg(json_build_object('ref', cp."referenceId", 'order', tp."order", 'label', tp.label, 'fen', tp.fen) ORDER BY tp."order")
              FROM tournament_positions tp LEFT JOIN chess_positions cp ON cp.id = tp."chessPositionId"
             WHERE tp."tournamentId" = t.id) AS positions,
           (h.id IS NOT NULL) AS "hasHost", ${personColumnsSql("h", null, "host")}
      FROM tournaments t LEFT JOIN users h ON h.id = t."hostUserId"
     WHERE t.slug = ${slug}`;
}

/** The edit form's model as a row (exported for the service: the PATCH answers the same shape). */
export function adminDetailOf(r: Record<string, unknown>, now: Date, adminId: bigint): AdminTournamentDetail {
  const tc = { initialSeconds: Number(r.initialSeconds), incrementSeconds: Number(r.incrementSeconds) };
  const clock = tournamentClockKey(tc) ?? "5+3";
  const duration = Number(r.durationMinutes);
  const positions = Array.isArray(r.positions)
    ? (r.positions as Record<string, unknown>[]).map((p) => ({
        ref: typeof p.ref === "string" ? p.ref : null,
        order: Number(p.order),
        label: String(p.label ?? "").slice(0, 80),
        fen: String(p.fen),
      }))
    : [];
  const { url, inviteUrl } = urls(r, adminId);
  const startedAt = msOf(r.startedAtMs);
  const endsAt = msOf(r.endsAtMs);
  return {
    ref: String(r.ref),
    slug: String(r.slug),
    name: String(r.name).slice(0, 100),
    description: String(r.description ?? "").slice(0, 280),
    clock,
    durationMinutes: (duration === 30 || duration === 90 ? duration : 60) as 30 | 60 | 90,
    startsAt: isoOf(msOf(r.startsAtMs) ?? 0),
    maxParticipants: r.cap === null || r.cap === undefined ? null : Number(r.cap),
    positions: positions.slice(0, 10),
    visibility: r.visibility === "INVITE" ? "invite" : "public",
    host: r.hasHost === true ? personLite(personFromRow(r, "host")) : null,
    phase: phaseOf(r, now),
    players: Number(r.players ?? 0),
    startedAt: startedAt === null ? null : isoOf(startedAt),
    endsAt: endsAt === null ? null : isoOf(endsAt),
    cancelledReason: typeof r.cancelledReason === "string" ? r.cancelledReason.slice(0, 200) : null,
    url,
    inviteUrl,
    version: Number(r.version),
  };
}

/** ADM-8c: the edit form's model, or null for an unknown slug. */
export async function getAdminTournament(db: SqlClient, slug: string, now: Date, adminId: bigint): Promise<AdminTournamentDetail | null> {
  const rows = await db.$queryRaw<Record<string, unknown>[]>(adminDetailSql(slug));
  return rows[0] ? adminDetailOf(rows[0], now, adminId) : null;
}
