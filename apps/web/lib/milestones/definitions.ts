// Milestones v1 (phase-10 plan §8.9) at the plan's web path. The catalogue lives in @repo/domain because the worker's
// MILESTONES_EVALUATE job imports it and the worker image does not contain apps/web (WP0-DOMAIN hand-back).
export * from "@repo/domain/milestones/definitions";
