// SP-2, the page `/s/<code>` and OG-2 read one projection (phase-09 plan §7.1, §7.2 `SharePublic`, §8.10, §11.3):
// the FEN, side to move, title/subtitle/themes, the sanitised note, the sharer's public card (null when the account is
// gone or `showUsername` is false: "from a Replay Chess player"), the practice slug when the share came from an active
// catalogue position, the default 5+0 clock, `imageVersion` and `createdAt`. Never the game ref, the ply, the colour
// or the opponent. One statement by `shares_code_key`; GETs never write (no view counter: views are PostHog events).
//
// `ownerRef` travels next to the DTO for the page's owner check only (computed outside any cache from the session);
// it is never part of SP-2's body.
import { POSITION_SHARE_DEFAULT_TC } from "@repo/contracts/http/play-paths";
import type { SharePublic } from "@repo/contracts/http/position-share";
import type { SqlClient } from "@repo/db/live";
import { shareTitleFor } from "./shareTitle";
import { sharedStartSql, publicPositionShareSql, type PublicShareRow, type SharedStartRow } from "./sql";

export type SharePublicRead =
  | { state: "live"; share: SharePublic; ownerRef: string | null }
  | { state: "revoked" }
  | { state: "unknown" };

const SHARER_NAME_MAX = 40;

function sideOf(fen: string): "w" | "b" {
  return fen.trim().split(/\s+/)[1] === "b" ? "b" : "w";
}

export function sharePublicOf(row: PublicShareRow): SharePublic | null {
  if (!row.fen) return null;
  const name = row.ownerName?.trim() ?? "";
  const shown = row.showUsername && row.ownerRef && name ? Array.from(name).slice(0, SHARER_NAME_MAX).join("") : null;
  return {
    code: row.code,
    fen: row.fen,
    sideToMove: sideOf(row.fen),
    title: shareTitleFor(row, shown),
    subtitle: row.subtitle,
    themes: row.themes.slice(0, 4),
    note: row.note,
    sharer: shown && row.ownerRef ? { displayName: shown, username: null, ref: row.ownerRef } : null,
    positionSlug: row.positionSlug,
    defaultTc: { ...POSITION_SHARE_DEFAULT_TC },
    imageVersion: row.imageVersion,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

export async function getSharePublic(db: SqlClient, code: string): Promise<SharePublicRead> {
  const rows = await db.$queryRaw<PublicShareRow[]>(publicPositionShareSql(code));
  const row = rows[0];
  if (!row) return { state: "unknown" };
  if (row.revoked) return { state: "revoked" };
  const share = sharePublicOf(row);
  return share ? { state: "live", share, ownerRef: row.ownerRef } : { state: "unknown" };
}

export type SharedStart = { fen: string; chessPositionId: bigint | null; title: string | null; subtitle: string | null };

/** A live POSITION share's start for a bot game or a challenge (`{kind: "shared", code}`); null when unknown or revoked. */
export async function getSharedStart(db: SqlClient, code: string): Promise<SharedStart | null> {
  const rows = await db.$queryRaw<SharedStartRow[]>(sharedStartSql(code));
  const row = rows[0];
  return row
    ? { fen: row.fen, chessPositionId: row.chessPositionId, title: shareTitleFor(row, row.sharerName), subtitle: row.subtitle }
    : null;
}
