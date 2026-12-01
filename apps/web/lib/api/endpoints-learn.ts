// The P8 Learn paths for api(): the catalogue, the lesson and drill writes and ADM-6 (phase-08 plan §7.2–§7.4; FIX-1). Same rule as ./endpoints.ts — each
// path is a literal that must equal its registry entry's `path` type, and endpoints-learn.test.ts checks the same at
// runtime — but kept out of the shared map: `endpoints.ts` is a root-layout module that every route's own chunks
// repeat, so a path only the Learn islands, the admin pages and the legacy /play pickers call would cost every route
// (the P4 `/onboarding/confirm` budget row) without being used there. These ship only with their callers. (A client
// error on one of them is reported with route id "unknown" by `routeIdForPath`, which reads the shared map only.)
import type { EndpointById, EndpointId } from "@repo/contracts/http/registry";

type PathOf<I extends EndpointId> = EndpointById<I>["path"];

type LearnPathTypes = {
  legends: PathOf<"catalog.legends">;
  openingIndex: PathOf<"catalog.openings.index">;
  opening: PathOf<"catalog.openings.get">;
  positions: PathOf<"catalog.positions.list">;
  position: PathOf<"catalog.positions.get">;
  legacyPickers: PathOf<"catalog.legacy.pickers">;
  adminLegends: PathOf<"admin.legends.list">;
  learnProgress: PathOf<"learn.progress">;
  learnLessonProgress: PathOf<"learn.lessons.progress">;
  learnOpeningDrill: PathOf<"learn.openings.drill">;
};

export const learnPaths = {
  legends: "/api/legends",
  openingIndex: "/api/openings/index",
  opening: "/api/openings/{slug}",
  positions: "/api/positions",
  position: "/api/positions/{slug}",
  legacyPickers: "/api/legacy/pickers",
  adminLegends: "/api/admin/legends",
  learnProgress: "/api/learn/progress",
  learnLessonProgress: "/api/learn/lessons/{slug}/progress",
  learnOpeningDrill: "/api/learn/openings/{slug}/drill",
} as const satisfies LearnPathTypes;

/** The registry id of each path (the test's source of truth). */
export const LEARN_ENDPOINT_IDS = {
  legends: "catalog.legends",
  openingIndex: "catalog.openings.index",
  opening: "catalog.openings.get",
  positions: "catalog.positions.list",
  position: "catalog.positions.get",
  legacyPickers: "catalog.legacy.pickers",
  adminLegends: "admin.legends.list",
  learnProgress: "learn.progress",
  learnLessonProgress: "learn.lessons.progress",
  learnOpeningDrill: "learn.openings.drill",
} as const satisfies Record<keyof typeof learnPaths, EndpointId>;
