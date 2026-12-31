// POST /internal/broadcast (kid `ops`, phase-02 plan 7.5, 7.11; phase-11 plan §7.5): a signed ops message, two kinds
// (`BroadcastBody`, CT/socket/internal.ts):
// - `{ v: 1, type: "restart", inSeconds: 5..600 }` (P2) → 202 `{ restartAt, rooms }`. Sets `draining` (no new sessions
//   or rematches) and sends `server:restarting {restartAt, resumes: true}` to every game and spectate room.
// - `{ v: 1, type: "notice", notice: SystemNoticeV1 | null }` (P11 WP-F) → 202 `{ ok: true, sockets }`. Keeps the
//   maintenance notice (`currentNotice`, src/system/notice.ts: new pairings are refused during an `online` window) and
//   sends `system:notice` to every socket; `null` clears it.
// Blocked at Caddy; reached through `docker compose exec websocket node dist/cli/internal.js broadcast --in 30` /
// `… notice --file -` (the ops-broadcast workflow and scripts/system/notice.ts).
import type { Express } from "express";
import { BroadcastBody, type BroadcastResponse, type NoticeBroadcastResponse } from "@repo/contracts/socket/internal";
import { applyNotice, type NoticeIo } from "../system/notice";
import { internalRoute, jsonOf, sendError, type InternalAuthDeps } from "./allow";

export interface BroadcastDeps extends InternalAuthDeps {
  announceRestart(inSeconds: number): { restartAt: number; rooms: number };
  /** The socket.io server the notice goes to (every socket). */
  io: NoticeIo;
}

export function mountBroadcast(app: Express, deps: BroadcastDeps): void {
  app.post(
    "/internal/broadcast",
    ...internalRoute(deps, "/internal/broadcast", (_req, res, { raw }) => {
      const parsed = BroadcastBody.safeParse(jsonOf(raw));
      if (!parsed.success) return sendError(res, 400, "validation_failed");
      if (parsed.data.type === "notice") {
        const { notice } = parsed.data;
        const sockets = applyNotice(deps.io, notice);
        deps.log.info("maintenance notice broadcast", {
          id: notice?.id ?? null,
          mode: notice?.mode ?? "cleared",
          affects: notice?.affects.join(",") ?? null,
          sockets,
        });
        res.status(202).json({ ok: true, sockets } satisfies NoticeBroadcastResponse);
        return;
      }
      const out = deps.announceRestart(parsed.data.inSeconds);
      deps.log.info("restart notice broadcast", { inSeconds: parsed.data.inSeconds, rooms: out.rooms });
      res.status(202).json(out satisfies BroadcastResponse);
    }),
  );
}
