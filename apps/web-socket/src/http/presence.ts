// POST /internal/presence (kids `web` and `wk`; phase-10 plan §8.11, FIX-1 verify-1 M7): which of the named members
// have a live socket now, from the in-memory PresenceRegistry (no I/O). The web asks before a CHALLENGE notification
// (a creator who watches the game start needs none), the worker's notification drain before REVIEW_READY (a member
// on the site sees the review land). The answer names only refs the caller sent; it never lists other users.
import type { Express } from "express";
import { PresenceQuery, type PresenceAnswer } from "@repo/contracts/socket/internal";
import type { PresenceRegistry } from "../presence/PresenceRegistry";
import { internalRoute, jsonOf, sendError, type InternalAuthDeps } from "./allow";

export interface PresenceRouteDeps extends InternalAuthDeps {
  presence: Pick<PresenceRegistry, "isOnline">;
}

export function mountPresence(app: Express, deps: PresenceRouteDeps): void {
  app.post(
    "/internal/presence",
    ...internalRoute(deps, "/internal/presence", (_req, res, ctx) => {
      const parsed = PresenceQuery.safeParse(jsonOf(ctx.raw));
      if (!parsed.success) {
        sendError(res, 400, "validation_failed");
        return;
      }
      const body: PresenceAnswer = { v: 1, online: [...new Set(parsed.data.userRefs)].filter((ref) => deps.presence.isOnline(ref)) };
      res.set("cache-control", "no-store").json(body);
    }),
  );
}
