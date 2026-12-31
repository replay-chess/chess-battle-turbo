// Worker → web internal calls of P10 (phase-10 plan §7.1 INT-P1…P3, §7.8, §8.4, §8.12). The worker runs the outbox and
// edge jobs; the steps that need web-held secrets (the billing provider key, Clerk's secret key) are web routes
// signed through ./auth.ts `internalFetch` / `signInternal` like every other internal hop (plan §0.2: P10 never builds
// headers). Bodies are strict and versioned. Registry entries: ../http/registry/account.ts.
import { z } from "zod";
import { Ref } from "../http/common";

/**
 * INT-P1 `POST /api/internal/account-purge/{deletionId}/{step}`: the purge steps the web runs. `billing_cancel` ends the
 * subscription at the payment provider (provider-neutral; an older deletion's step under the previous provider's key
 * reads as this one, domain `normalisePurgeSteps`); `billing_customer_delete` deletes and anonymises the provider's
 * customer once the cancel is settled (security review M5).
 */
export const WEB_PURGE_STEPS = ["billing_cancel", "billing_customer_delete", "clerk_delete"] as const;
export type WebPurgeStep = (typeof WEB_PURGE_STEPS)[number];

/** `account_deletions.id`: a cuid (it never names the deleted user). */
export const AccountPurgeParams = z.object({ deletionId: Ref, step: z.enum(WEB_PURGE_STEPS) });
export type AccountPurgeParams = z.infer<typeof AccountPurgeParams>;
export const AccountPurgeBody = z.strictObject({ v: z.literal(1) });
export type AccountPurgeBody = z.infer<typeof AccountPurgeBody>;
/**
 * `done` (or already done: idempotent by the step's stored state), `skipped` (nothing to do), or `retired_provider`
 * (`billing_cancel` only: the subscription belongs to a retired billing provider; recorded, owner action, security
 * review H1).
 */
export const AccountPurgeResult = z.object({ status: z.enum(["done", "skipped", "retired_provider"]) });
export type AccountPurgeResult = z.infer<typeof AccountPurgeResult>;

/** INT-P2 `POST /api/internal/billing/pause-edge`: the pause window starts or ends (D6, §8.4). */
export const PAUSE_EDGES = ["start", "end"] as const;
export type PauseEdge = (typeof PAUSE_EDGES)[number];
export const PauseEdgeBody = z.strictObject({ v: z.literal(1), userRef: Ref, edge: z.enum(PAUSE_EDGES) });
export type PauseEdgeBody = z.infer<typeof PauseEdgeBody>;
/** The view state after the edge was applied (re-derived; entitlement and Clerk claims synced). */
export const PauseEdgeResult = z.object({ state: z.string().max(24) });
export type PauseEdgeResult = z.infer<typeof PauseEdgeResult>;

/** INT-P3 `POST /api/internal/billing/customer-sync`: push the member's current email to the billing customer. */
export const CustomerSyncBody = z.strictObject({ v: z.literal(1), userRef: Ref });
export type CustomerSyncBody = z.infer<typeof CustomerSyncBody>;
export const CustomerSyncResult = z.object({ status: z.enum(["done", "skipped"]) });
export type CustomerSyncResult = z.infer<typeof CustomerSyncResult>;

/** The web paths the worker calls (the worker's `wk` key signs them; the web accepts `wk` only on these). */
export const ACCOUNT_INTERNAL_PATHS = {
  purgeStep: "/api/internal/account-purge/{deletionId}/{step}",
  pauseEdge: "/api/internal/billing/pause-edge",
  customerSync: "/api/internal/billing/customer-sync",
} as const;

/** Every web purge step is retried as a future-dated job row; a failure after this many attempts is fatal (§8.12). */
export const PURGE_STEP_MAX_ATTEMPTS = 10;
