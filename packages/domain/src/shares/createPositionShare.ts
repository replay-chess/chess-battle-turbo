// SP-1 `POST /api/shared-positions` (phase-09 plan §7.1, §7.5, §8.10, §11.2): a member shares a position at
// `/s/<code>`. Sources:
//   catalogue — a practice position the web resolved through its P8 seam (WEB/lib/play/legend-source.ts): FEN,
//               `chessPositionId`, "Kasparov vs Topalov, 1999" / "After 23…Qd6", themes;
//   fen       — a raw position (compare view, analysis): legality only, "White to move";
//   game      — one of the viewer's own games at `ply` plies from its start: 404 unknown game, 403 someone else's
//               game, 409 `live_game` while it is waiting or in progress (no help during a game), 400 for a ply past
//               the end. Title "From {name}'s game", subtitle "Move n · Side to move"; `gameId`/`ply`/`color` are kept
//               for the owner's own reference and never returned by SP-2.
// Then: the FEN check (422 `illegal_position`), the sanitised note, and ONE statement for the durable daily cap (20
// per 24 h counted from `shares`, 429 `share_daily_limit` with the time the oldest leaves the window) and the insert,
// behind a per-owner advisory lock in the same transaction. A random-code collision (40 bits) retries with a new code
// at most 3 times. Idempotency (Idempotency-Key) is the route's.
import { randomBytes } from "node:crypto";
import { encodeShareCode } from "@repo/contracts/http/share";
import type { Prisma } from "@repo/db";
import type { SqlClient } from "@repo/db/live";
import { Chess } from "chess.js";
import { ShareError } from "./errors";
import { checkShareFen } from "./fen";
import { sanitizeNote } from "./sanitizeNote";
import { fenHeading, gameHeading, type ShareHeading } from "./shareTitle";
import {
  createPositionShareSql,
  ownerLiveGameSql,
  positionShareLockSql,
  sourceGameSql,
  type CreateOutcomeRow,
  type SourceGameRow,
} from "./sql";

/** Statements run in order inside ONE transaction, each returning its rows (Prisma's batch `$transaction`). */
export type SqlBatch = (statements: readonly Prisma.Sql[]) => Promise<unknown[][]>;

export const POSITION_SHARE_CODE_ATTEMPTS = 3;
const DAY_MS = 86_400_000;

export type ShareSourceInput =
  | {
      kind: "catalogue";
      slug: string;
      fen: string;
      chessPositionId: bigint;
      heading: ShareHeading;
    }
  | { kind: "fen"; fen: string }
  | { kind: "game"; ref: string; ply: number };

export type CreatePositionShareInput = {
  owner: { id: bigint; displayName: string };
  source: ShareSourceInput;
  note?: string | null;
};

export type CreatePositionShareDeps = {
  db: SqlClient;
  transaction: SqlBatch;
  /** Injected in tests to force collisions; defaults to crypto.randomBytes. */
  random?: (n: number) => Uint8Array;
};

export type CreatePositionShareResult = {
  code: string;
  imageVersion: number;
  /** The analytics source (`shared_position_created.from`) the web reports. */
  source: ShareSourceInput["kind"];
  hasNote: boolean;
};

type Resolved = {
  fen: string;
  chessPositionId: bigint | null;
  gameId: bigint | null;
  ply: number | null;
  color: "w" | "b" | null;
  heading: ShareHeading;
};

/** `retryAfterSec` of the daily cap: the oldest share in the window + 24 h − now (at least 1 s). */
export function dailyCapRetryAfterSec(oldestAt: Date, nowAt: Date): number {
  const ms = new Date(oldestAt).getTime() + DAY_MS - new Date(nowAt).getTime();
  return Math.max(1, Math.ceil(ms / 1000));
}

function illegal(reason: string): ShareError {
  return new ShareError("illegal_position", { message: "This position can't be shared.", details: { reason } });
}

function legalFen(fen: string): { fen: string; sideToMove: "w" | "b" } {
  const check = checkShareFen(fen);
  if (!check.ok) throw illegal(check.reason);
  return { fen: check.fen, sideToMove: check.sideToMove };
}

/** The FEN `ply` plies after the game's start (0 = the start position). */
export function fenAtPly(startingFen: string, moves: string, ply: number): string {
  const list = moves.trim() === "" ? [] : moves.trim().split(/\s+/);
  if (ply > list.length) {
    throw new ShareError("validation_failed", { fields: { sourcePly: `The game has ${list.length} moves` } });
  }
  let chess: Chess;
  try {
    chess = new Chess(startingFen);
  } catch {
    throw illegal("fen_rejected");
  }
  for (const uci of list.slice(0, ply)) {
    try {
      chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.length > 4 ? uci[4] : undefined });
    } catch {
      throw illegal("moves_rejected");
    }
  }
  return chess.fen();
}

const LIVE_GAME_MESSAGE = "You can share this position after the game ends.";

function liveGameError(): ShareError {
  return new ShareError("conflict", { message: LIVE_GAME_MESSAGE, details: { reason: "live_game" } });
}

/** 409 live_game while the owner plays a live human game (FEN and practice sources; a game source checks its own row). */
async function refuseDuringLiveGame(db: SqlClient, ownerId: bigint): Promise<void> {
  const rows = await db.$queryRaw<{ ref: string }[]>(ownerLiveGameSql(ownerId));
  if (rows[0]) throw liveGameError();
}

async function resolveSource(db: SqlClient, owner: CreatePositionShareInput["owner"], source: ShareSourceInput): Promise<Resolved> {
  switch (source.kind) {
    case "catalogue": {
      const { fen } = legalFen(source.fen);
      await refuseDuringLiveGame(db, owner.id);
      return { fen, chessPositionId: source.chessPositionId, gameId: null, ply: null, color: null, heading: source.heading };
    }
    case "fen": {
      const { fen, sideToMove } = legalFen(source.fen);
      await refuseDuringLiveGame(db, owner.id);
      return { fen, chessPositionId: null, gameId: null, ply: null, color: null, heading: fenHeading(sideToMove) };
    }
    case "game": {
      const rows = await db.$queryRaw<SourceGameRow[]>(sourceGameSql(owner.id, source.ref));
      const game = rows[0];
      if (!game) throw new ShareError("not_found", { message: "That game does not exist." });
      if (!game.mine) throw new ShareError("forbidden", { message: "You can only share positions from your own games." });
      if (game.status === "IN_PROGRESS" || game.status === "WAITING_FOR_OPPONENT") throw liveGameError();
      const { fen, sideToMove } = legalFen(fenAtPly(game.startingFen, game.moves, source.ply));
      return {
        fen,
        chessPositionId: null,
        gameId: game.id,
        ply: source.ply,
        color: game.color,
        heading: gameHeading(owner.displayName, fen, sideToMove),
      };
    }
  }
}

export async function createPositionShare(
  input: CreatePositionShareInput,
  deps: CreatePositionShareDeps,
): Promise<CreatePositionShareResult> {
  const resolved = await resolveSource(deps.db, input.owner, input.source);
  const note = sanitizeNote(input.note);
  const random = deps.random ?? ((n: number) => randomBytes(n));
  for (let attempt = 0; attempt < POSITION_SHARE_CODE_ATTEMPTS; attempt++) {
    const code = encodeShareCode(random(5));
    const [, rows] = await deps.transaction([
      positionShareLockSql(input.owner.id),
      createPositionShareSql({
        ownerId: input.owner.id,
        code,
        fen: resolved.fen,
        chessPositionId: resolved.chessPositionId,
        gameId: resolved.gameId,
        ply: resolved.ply,
        color: resolved.color,
        title: resolved.heading.title,
        subtitle: resolved.heading.subtitle,
        note,
        themes: resolved.heading.themes,
      }),
    ]);
    const row = (rows as CreateOutcomeRow[] | undefined)?.[0];
    if (!row) continue; // the random code already exists: try another
    if (row.outcome === "capped") {
      throw new ShareError("rate_limited", {
        message: "You've shared 20 positions today. Try again tomorrow.",
        retryAfterSec: dailyCapRetryAfterSec(row.oldestAt ?? new Date(), row.nowAt ?? new Date()),
        details: { window: "day", reason: "share_daily_limit" },
      });
    }
    return { code: row.code!, imageVersion: row.imageVersion ?? 1, source: input.source.kind, hasNote: note !== null };
  }
  throw new Error(`createPositionShare: ${POSITION_SHARE_CODE_ATTEMPTS} share codes in a row collided`);
}
