// Notification dispatch rules (phase-10 plan §8.11 table) at the plan's web path; implemented in @repo/domain, shared
// with the worker's dispatcher (the web producers decide initial delivery statuses with it).
export * from "@repo/domain/notify/dispatch-rules";
