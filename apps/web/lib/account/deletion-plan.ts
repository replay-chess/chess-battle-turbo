// Account deletion as data (phase-10 plan §8.12, D7) at the plan's web path. Implemented in @repo/domain: the web's
// `account-deletion` service runs the transaction plan, the worker's ACCOUNT_PURGE job runs the step machine.
export * from "@repo/domain/account/deletion-plan";
