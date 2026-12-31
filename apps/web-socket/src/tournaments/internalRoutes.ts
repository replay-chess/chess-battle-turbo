// WS-7 `POST /internal/tournaments/schedule` (phase-12 plan §7.5, D12-10): the web pushes schedule changes from
// `after()` (create, patch, start, end, cancel, duplicate, finalize, TH-1), signed with kid `web` (allow.ts verifies the
// HMAC, the replay guard and the kid's path list). Body `{ v: 1, items: ScheduleItem[] ≤ 20, removed?: [] }` → 202
// `{ armed }`: the runtime upserts each arena, re-arms its timers and tells the room what changed (`started`,
// `updated`, `cancelled`, `ending_soon`). While TOURNAMENT_ENGINE is off the route answers 202 `{ armed: 0 }` and
// changes nothing (interface check D-E). A body of a newer `v` than this image knows is logged and answered 202 with
// the current count, never a crash (plan §14.3 "Versioned payloads").
import type { Express } from "express";
import {
  ScheduleUpsertBody,
  TOURNAMENT_INTERNAL_PATHS,
  TOURNAMENT_INTERNAL_V,
  type ScheduleUpsertResult,
} from "@repo/contracts/internal/tournaments";
import { internalRoute, jsonOf, sendError, type InternalAuthDeps } from "../http/allow";
import type { TournamentRuntime } from "./TournamentRuntime";

export interface TournamentRoutesDeps extends InternalAuthDeps {
  /** null while TOURNAMENT_ENGINE is off. */
  runtime(): TournamentRuntime | null;
}

export function mountTournamentRoutes(app: Express, deps: TournamentRoutesDeps): void {
  app.post(
    TOURNAMENT_INTERNAL_PATHS.socketSchedule,
    ...internalRoute(deps, "/internal/tournaments/schedule", (_req, res, { raw }) => {
      const json = jsonOf(raw);
      const runtime = deps.runtime();
      const v = json && typeof json === "object" ? (json as { v?: unknown }).v : undefined;
      if (typeof v === "number" && v > TOURNAMENT_INTERNAL_V) {
        deps.log.warn("schedule push of a newer version ignored", { v });
        deps.metrics.count("ws.tournament.schedule_push", { result: "newer_v" });
        res.status(202).json({ armed: runtime?.armedCount() ?? 0 } satisfies ScheduleUpsertResult);
        return;
      }
      const parsed = ScheduleUpsertBody.safeParse(json);
      if (!parsed.success) return sendError(res, 400, "validation_failed");
      if (!runtime) {
        deps.metrics.count("ws.tournament.schedule_push", { result: "engine_off" });
        res.status(202).json({ armed: 0 } satisfies ScheduleUpsertResult);
        return;
      }
      const armed = runtime.upsert(parsed.data.items, parsed.data.removed ?? []);
      deps.metrics.count("ws.tournament.schedule_push", { result: "ok" });
      res.status(202).json({ armed } satisfies ScheduleUpsertResult);
    }),
  );
}
