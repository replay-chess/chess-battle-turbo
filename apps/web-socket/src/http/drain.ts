// POST /internal/drain (kid `ops`, phase-02 plan 7.5): `{ v: 1 }` → 202, then the same drain as SIGTERM
// (src/persist/drain.ts) and a clean exit, so compose's restart policy brings a fresh process up that restores the
// games (manual use only). Blocked at Caddy.
// P12 (phase-12 plan §7.5 WS-5, §14.3): while an arena is live the drain answers 409 `{ activeTournaments }` unless the
// body says `force: true` (a redeploy during a live arena loses the in-memory pools; roll forward or cancel first).
import type { Express } from "express";
import { DrainBody } from "@repo/contracts/socket/internal";
import { z } from "zod";
import { internalRoute, jsonOf, sendError, type InternalAuthDeps } from "./allow";

export interface DrainRouteDeps extends InternalAuthDeps {
  requestDrain(): void;
  /** P12: live arenas of this process (0 while TOURNAMENT_ENGINE is off). */
  activeTournaments?(): number;
}

/** P2's body plus the P12 `force` flag (`DrainBody` is strict: the extension keeps it strict). */
export const DrainBodyP12 = DrainBody.extend({ force: z.boolean().optional() });

export function mountDrain(app: Express, deps: DrainRouteDeps): void {
  app.post(
    "/internal/drain",
    ...internalRoute(deps, "/internal/drain", (_req, res, { raw }) => {
      const body = DrainBodyP12.safeParse(jsonOf(raw));
      if (!body.success) return sendError(res, 400, "validation_failed");
      const activeTournaments = deps.activeTournaments?.() ?? 0;
      if (activeTournaments > 0 && body.data.force !== true) {
        deps.log.warn("drain refused: a tournament is live", { activeTournaments });
        deps.metrics.count("ws.drain.refused", { reason: "tournament" });
        res.status(409).json({ activeTournaments });
        return;
      }
      if (activeTournaments > 0) deps.log.warn("drain forced during a live tournament", { activeTournaments });
      res.status(202).json({ draining: true });
      deps.log.info("drain requested over /internal/drain");
      // After the response is flushed.
      setImmediate(() => deps.requestDrain());
    }),
  );
}
