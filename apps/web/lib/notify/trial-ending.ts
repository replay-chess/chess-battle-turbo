// The trial-ending reminder (phase-10 plan §8.17) at the plan's web path; implemented in @repo/domain: the web producer
// and cron backstop build the row with it, the worker's dispatcher makes the send-time decision with it.
export * from "@repo/domain/notify/trial-ending";
