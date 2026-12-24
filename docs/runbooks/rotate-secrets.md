# Rotate secrets runbook

Phase 13 plan §11.1, §11.2, D19, §7.9. Every production secret is rotated every **180 days**, and **at once** when it may
have been exposed. This file names variables only; values are generated on the owner's laptop, entered once into the
place that holds them (Vercel marked Sensitive, a GitHub environment secret, an OCI env file rendered from
`WS_ENV_FILE` / `WORKER_ENV_FILE`) and kept in the password manager. A value is never pasted into a chat, an issue, a
commit, a log or a command line.

Fresh values: `openssl rand -base64 32` (a key of a kid ring is `kid:<that value>`). Never reuse a dev value in
production or one service's key in another (preflight P10 compares SHA-256 fingerprints, never values).

After every rotation: the names check (values never read into output) and the smoke.

```bash
pnpm --filter web exec tsx scripts/launch/check-env.ts --no-code --no-oci --vercel-names ~/replay-launch/vercel-prod.names --environment production
pnpm --filter web exec tsx scripts/launch/check-env.ts --no-code --no-oci --env-file ~/replay-launch/socket.env --service socket --environment production
pnpm --filter web exec tsx scripts/launch/check-env.ts --no-code --no-oci --env-file ~/replay-launch/worker.env --service worker --environment production
PROD_SMOKE_LIVE=1 PROD_SMOKE_BASE_URL=https://www.playchess.tech pnpm --filter web test:prod-smoke --retries=0
```

(`--env-file` prints names and kids only. Delete the rendered env files from `~/replay-launch/` afterwards.)

## 1. Inventory (production)

| Name | Held by | Rotation | Effect on users |
|---|---|---|---|
| `INTERNAL_API_SECRET` | web, socket box, worker VM (kid rings, §2) | kid ring, no downtime | none |
| `SOCKET_TOKEN_SECRET` | web (signs), socket (verifies) | kid ring, no downtime | none (tokens live 15 min) |
| `ACCOUNT_DATA_KEYS` | web (seals), worker (opens) | kid ring: the first key seals, any key opens; keep an old key until every deletion it sealed is purged and, with store purchases on, until the `store-purchases` daily task has run twice (it seals the Google purchase tokens again) | none |
| `CRON_SECRET` | web (Vercel cron) | replace; Vercel sends the new bearer on the next run | none |
| `SIGNED_COOKIE_SECRET` | web | replace (≥ 32 characters) | the 120-second claim cookies (`rc_onb`, `rc_act`) and a Lichess link started before the switch stop verifying: the member waits for the refreshed session token or starts the link again |
| `RATE_LIMIT_IP_PEPPER` | web | replace | rate-limit buckets restart (they are UNLOGGED and reset on a compute restart anyway) |
| `UNSUBSCRIBE_SECRET`, `PUSH_CLICK_SECRET` | web, worker | replace both sides in one release | links in e-mails sent before stop working; members use Settings › Notifications instead |
| `HASH_PEPPER` | web, worker, launch shell | **never rotated** (rotation forgets every trial in the trial ledger, P4); on exposure the owner decides with that cost in view | — |
| `CLERK_SECRET_KEY` | web, launch shell | Clerk allows several secret keys: create the new one, deploy, delete the old one | none |
| `CLERK_WEBHOOK_SIGNING_SECRET` | web | Clerk → Webhooks → the endpoint → rotate signing secret; set the new value, redeploy; Svix retries cover the minute between | none |
| `OPENROUTER_API_KEY` | web, worker (one key each, credit-limited) | create a new key in OpenRouter with the same credit limit, deploy, revoke the old one | none |
| `OPENROUTER_API_KEY_CI` | GitHub secret (nightly live smoke) | same | — |
| `RESEND_API_KEY` | web, worker, launch shell | create, deploy, revoke | none |
| `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` | web, worker | one token per bucket scope (Cloudflare → R2 → API tokens): create, deploy, revoke | none |
| `R2_BACKUP_ACCESS_KEY_ID` / `R2_BACKUP_SECRET_ACCESS_KEY` | worker | Object R/W on `replay-backups` only: create, deploy the worker, revoke; then a manual backup (`restore-from-backup.md` §3) | none |
| `BACKUP_AGE_RECIPIENT` (public) and its private key | worker (public key); the owner's password manager (private key) | `age-keygen` a new pair, deploy the new recipient, keep the old private key for 28 days (until the last copy encrypted with it expires), then delete it | none |
| `VAPID_PRIVATE_KEY` + `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | worker, web | only on exposure: every push subscription is bound to the public key, so members must re-enable push | push stops until re-enabled |
| `APNS_PRIVATE_KEY` + `APNS_KEY_ID` | worker | Apple Developer → Keys: create a second APNs key, deploy both names together, revoke the old key (a team has two at most) | none: device tokens belong to the app, not to the key |
| `FCM_PRIVATE_KEY` + `FCM_CLIENT_EMAIL` | worker | Google Cloud → the Firebase service account → Keys: add a key, deploy, delete the old one | none |
| `APP_STORE_PRIVATE_KEY` + `APP_STORE_KEY_ID` | web | App Store Connect → Users and Access → Integrations → In-App Purchase: create a second key, deploy both names together, revoke the old key (`store-billing.md`) | none |
| `GOOGLE_PLAY_SERVICE_ACCOUNT` | web | Google Cloud → the Play service account → Keys: add a key, deploy, delete the old one | none |
| `APPLE_SIGNIN_PRIVATE_KEY` + `APPLE_SIGNIN_KEY_ID` | web | Apple Developer → Keys: create a second Sign in with Apple key, deploy both names together, revoke the old key | none |
| `POSTHOG_PERSONAL_API_KEY`, `POSTHOG_FEATURE_FLAGS_KEY` | worker / launch shell / web | PostHog → Personal API keys: create, deploy, delete | none |
| `SENTRY_AUTH_TOKEN` (build), `SENTRY_RELEASE_TOKEN`, `SENTRY_ALERTS_TOKEN` | Vercel build, GitHub, launch shell | Sentry → Auth tokens: create, replace, revoke | none |
| `EDGE_CONFIG` | web | Vercel → Edge Config → `replay-ops` → Tokens: create, update the connection string, delete the old token | none |
| `VERCEL_API_TOKEN`, `VERCEL_TOKEN`, `VERCEL_AUTOMATION_BYPASS_SECRET` | launch shell, GitHub | create, replace, delete | — |
| `NEON_API_KEY` | GitHub `production` environment, launch shell | Neon → API keys: create, replace, revoke | — |
| Neon role passwords (`replay_app`, `replay_realtime`, `replay_worker`, `replay_backup`; the owner role) | inside `DATABASE_URL`, `WORKER_DATABASE_URL`, `BACKUP_DATABASE_URL`, `PROD_DIRECT_URL` | §3 | a few seconds of failed queries per service unless done in the order of §3 |
| `CLOUDFLARE_DNS_TOKEN` | launch shell | expires at T+7 d by design; create a new one only for a DNS change | — |
| `OCI_SSH_KEY` | GitHub, the owner's `~/.ssh/oci_deploy` | §4 | — |
| `WS_ENV_FILE`, `WORKER_ENV_FILE` | GitHub `production` environment | re-render after any value inside them changes; `deploy-oci.yml` copies them to the boxes (mode 600) | — |
| payment provider keys | web, launch shell | §5 | — |

## 2. Kid rings (`INTERNAL_API_SECRET`, `SOCKET_TOKEN_SECRET`, `ACCOUNT_DATA_KEYS`)

A ring is `kid:base64[,kid:base64…]`; the **first** key signs (or seals), every key in the ring is accepted (or opens).
The production layout of `INTERNAL_API_SECRET` (`ops/env/manifest.ts` `INTERNAL_KID_LAYOUT`): web signs `web` and
`webwk` and accepts `wk` and `ws` (Phase 12's arena routes INT-9/10/11 are socket-signed); the socket box signs `ws` and
accepts `web`, `wk`, `ops`; the worker signs `wk` and accepts
`ws`, `webwk`, `opswk` and never holds `web` or `ops`. The `ops` and `opswk` keys live only inside the rendered OCI env
files.

To rotate one kid (say `wk`) without downtime:

1. Generate a new key under a new kid name (`wk2`).
2. **Add it as accepted** on every receiver of that kid (web and socket for `wk`; web and worker for `ws`): append `wk2:<key>` to their rings;
   deploy them (Vercel redeploy; `deploy-oci.yml` `targets: socket`).
3. **Move it first** on the signer (the worker): `wk2:<key>` first, the old `wk` removed from the signer; deploy
   `targets: worker`.
4. **Drop the old kid** from every receiver; deploy again.
5. Check: `check-env.ts --env-file … --service <s> --environment production` shows the expected kids per service;
   `/api/health`, `/ready`, `/worker/ready`; a review finishes (worker → socket emit), a game move persists.

`SOCKET_TOKEN_SECRET`: the same three steps with the socket as receiver and the web as signer. `ACCOUNT_DATA_KEYS`: put
the new key first on web and worker together; keep the old key in both rings until no `account_deletions` row sealed
with its kid is still open (the worker nulls the column after the purge) and, with store purchases on, the daily
`store-purchases` task has run twice (it seals the Google purchase tokens again with the first key).

## 3. Neon role passwords

Order per role, so each service is down for at most its own reconnect:

1. Neon console → project `replay-chess` → Roles → the role → Reset password (or the API with `NEON_API_KEY`). Type first:
   `I am resetting the password of the Neon role <role> on the branch production of project replay-chess`
2. Put the new connection string into the one place that holds it: `replay_app` → Vercel `DATABASE_URL`; `replay_realtime`
   → `WS_ENV_FILE` `DATABASE_URL`; `replay_worker` → `WORKER_ENV_FILE` `WORKER_DATABASE_URL`; `replay_backup` →
   `WORKER_ENV_FILE` `BACKUP_DATABASE_URL`; the owner role → `PROD_DIRECT_URL` (GitHub `production` environment, launch
   shell).
3. Redeploy that service (Vercel redeploy of the current build; `deploy-oci.yml` with the current `image_tag`).
4. Check: `curl -sS 'https://www.playchess.tech/api/health?deep=1'` (`db.ok`), `/ready` (`dbOkAt` recent), a manual backup
   for `replay_backup`.

Role settings, grants and default privileges are not affected by a password reset; `check-grants.ts --url-env
PROD_DIRECT_URL --i-am-in-the-window` confirms.

## 4. OCI SSH key

1. `ssh-keygen -t ed25519 -f ~/.ssh/oci_deploy_new`.
2. Append the new public key to `~deploy/.ssh/authorized_keys` on each box (over the old key); log in with the new key.
3. Replace the GitHub secret `OCI_SSH_KEY`; run `deploy-oci.yml` once (dev first) to prove it.
4. Remove the old public key from each box. Type first: `I am removing the old deploy key from the OCI boxes`.

## 5. Payment provider keys

Through the provider's dashboard; the names are those of the provider block of `ops/env/manifest.ts`. Current provider:
Polar (`docs/runbooks/billing.md` has the full steps).

- Access token: Polar tokens cannot be rotated in place. Create a new organization access token with the same scopes
  only (`checkouts:write`, `customers:write`, `subscriptions:write`, `orders:read`, `refunds:write`,
  `customer_sessions:write`), set `POLAR_ACCESS_TOKEN` in Vercel `replay-chess` Production and the launch shell,
  redeploy, then revoke the old token. The optional preflight read token (`POLAR_PREFLIGHT_READ_TOKEN`) is replaced the
  same way.
- Webhook secret: Polar generates it and stops signing with the old one the moment it is reset, so the app accepts two:
  set `POLAR_WEBHOOK_SECRET_PREVIOUS` to the current secret, reset the endpoint's secret in the dashboard (or
  `PATCH /v1/webhooks/endpoints/{id}/secret`), copy the new value straight into `POLAR_WEBHOOK_SECRET`, redeploy; after a
  day with no `401`, remove `POLAR_WEBHOOK_SECRET_PREVIOUS` and redeploy (`billing.md` "Webhook secret rotation"). A
  leaked secret: the same, without the previous-secret step.

Afterwards run the reconcile dry run (`backfill-all.ts --only reconcile-billing`) to prove the token reads.

## 6. On exposure

1. Which name, where it appeared, since when. A key in a commit is exposed even if the commit is reverted (the repository
   is public).
2. Rotate it now (the table above), starting with the signer when it is a ring key (a leaked key must stop being
   accepted: put the new kid first, then drop the leaked one at once instead of after a grace period).
3. History check: `gitleaks git --log-opts=--all --redact` (the baseline `.gitleaks.toml` allow-lists only the known
   historical test fixtures).
4. Look for use: Sentry and Vercel logs for unexpected callers of internal routes (401 bursts); the provider dashboards.
5. Incident note ([`incident.md`](incident.md)); if member data may have been read, the owner decides about notification.
