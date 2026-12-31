// The durable email budget (phase-10 plan §8.11, D17) at the plan's web path; implemented in @repo/domain, shared with
// the worker's dispatcher, which runs `EMAIL_BUDGET_RESERVE_SQL`.
export * from "@repo/domain/notify/email-budget";
