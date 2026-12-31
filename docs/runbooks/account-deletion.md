# Runbook: account deletion and its purge outbox

Owner: Phase 10 (WP5). Plan: `docs/plan/phase-10-profile-settings-membership-notifications.md` §8.12 (D7), §7.8
(`ACCOUNT_PURGE`), §11.3. Code: `apps/web/lib/services/account-deletion.ts` (the transaction and the web steps),
`packages/domain/src/account/deletion-plan.ts` (statements, blockers, step machine),
`apps/analysis-worker/src/jobs/account/account-purge.ts` (the worker steps).

## What happens

1. **The transaction** (web, `DELETE /api/me`, Clerk `user.deleted`, or an admin): one transaction locks the member's
   row, checks the typed username (self-service only) and the blockers (a live game, the last admin, a hosted lobby or
   running tournament), then: the trial ledger row (salted email hash, so a deleted member cannot take a second trial),
   one `account_deletions` row (the outbox), the anonymisation of shared rows (`"Deleted player"` on the opponent's
   games and finished standings; open reports about the member deleted, resolved ones unlinked; consent records
   unlinked), the rows that are only theirs, `DELETE FROM users` (cascades), one `ACCOUNT_PURGE` job and one audit row
   (`account.deleted`, target = the peppered ref hash). Nothing outside Postgres is touched inside the transaction.
2. **The outbox** (`account_deletions.steps`), run by `ACCOUNT_PURGE` (priority 90) and, for the first two, tried once
   inline right after the response:

   | Step | Runs on | Action | Secret nulled after |
   |---|---|---|---|
   | `billing_cancel` | web (INT-P1) | cancel the subscription now through the provider seam (`cancelNow`) | `billingSubscriptionId` |
   | `clerk_delete` | web (INT-P1) | delete the Clerk user (404 = done). Skipped for `source = clerk` | `clerkUserId` |
   | `lichess_revoke` | worker | always `skipped` (P4 keeps no Lichess token, F-API-3) | — |
   | `r2_delete` | worker | list and delete `avatars/<ref>/` (media bucket) and `exports/<ref>/` (private bucket) | — |
   | `posthog_delete` | worker | look up the person by the old ref and delete it | `posthogDistinctId` |
   | `confirmation_email` | worker | "Your ReplayChess account is deleted" to the sealed address (`ACCOUNT_DATA_KEYS`) | `emailEnc` |

   Each failed attempt is recorded on its step (`attempts`, `lastError`) and retried as a future-dated job row
   (1 min, 5 min, 30 min, 2 h, then 6 h), never a sleep. After 10 failed attempts the step is `failed` and the worker
   raises a Sentry `fatal` issue naming the deletion id (never an address or a Clerk id). `completedAt` is set when
   every step is `done` or `skipped`.

## Where a Clerk delete really happens

Only on a Vercel deployment (`VERCEL=1`) whose `NEXT_PUBLIC_APP_ENV` is `dev` or `production`
(`realClerkDeletesAllowed()`). Every local run (`next dev`, `next start`, the e2e builds, any APP_ENV) records the
step instead of calling Clerk, so a workstation never deletes a pool or shared Clerk user.

## Checks

- A deletion's state: `SELECT id, source, steps, "requestedAt", "completedAt", "lastError" FROM account_deletions
  ORDER BY "requestedAt" DESC LIMIT 20;` (no PII: hashes, step states, provider ids until their step is done).
- Open deletions: `… WHERE "completedAt" IS NULL`. Its job: `SELECT * FROM jobs WHERE "dedupeKey" = 'purge:<id>';`.
- Test environments: `GET /api/dev/account-deletions/latest[?ref=<old user ref>]` with `x-e2e-token`.

## When a step is stuck or `failed`

- **`billing_cancel` failed (the member could still be charged).** Highest priority. In the payment provider's
  dashboard (Polar), find the subscription by the id still stored in `account_deletions."billingSubscriptionId"` (or
  the customer `"billingCustomerId"`) and cancel it immediately (revoke now, not cancel at period end). Then mark the
  step done so the purge continues:
  `UPDATE account_deletions SET steps = jsonb_set(steps, '{billing_cancel}', jsonb_build_object('status','done',
  'attempts', (steps->'billing_cancel'->>'attempts')::int, 'lastError', null, 'doneAt', to_char(now() AT TIME ZONE 'UTC',
  'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))), "billingSubscriptionId" = NULL WHERE id = '<id>';` and re-arm the job (below). The
  provider keeps the invoices (tax law); that is expected and disclosed.
- **`clerk_delete` failed.** Delete the user in the Clerk dashboard by the id in `"clerkUserId"`, then mark the step
  done and null `"clerkUserId"` the same way.
- **`r2_delete` / `posthog_delete` / `confirmation_email` failed.** Usually configuration (R2 credentials, the PostHog
  personal API key and project id, `ACCOUNT_DATA_KEYS` or the email transport). Fix the configuration, then set the step
  back to `pending` with `attempts` 0 and re-arm the job. A lost confirmation email after the address was nulled cannot
  be re-sent (by design).
- **Re-arm the job:** `UPDATE jobs SET status = 'QUEUED', "runAt" = now() AT TIME ZONE 'UTC', attempts = 0,
  "lockedBy" = NULL, "lockedAt" = NULL WHERE "dedupeKey" = 'purge:<id>';` then kick the worker (or wait for its next
  drain).

## Never

- Never delete `account_deletions` rows by hand before `completedAt` is set: the row is the only record of which
  external systems still hold the member's data.
- Never run a deletion against Neon from a workstation script; deletions go through the product (`DELETE /api/me`,
  Clerk `user.deleted`).
- Backups clear within 30 days (architecture §2.3.9); the copy "Backups clear within 30 days" depends on that retention.
