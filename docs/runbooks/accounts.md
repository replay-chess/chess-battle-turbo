# Accounts runbook (what is set where)

Phase 13 plan §2.1 "Accounts and plans", §7.3, §7.8, §7.9, §11.7, §13 WP-A (tasks A1–A7). Every account, plan, project
and setting the production launch depends on, who holds it, and the owner step that sets it. **No secret, no value, no
personal e-mail address is written here**: variable names only; the values are in the owner's password manager and in
the places named below. Account e-mails, ids, IP-level details and the registrar account live in the gitignored
`CLAUDE.local.md` on the owner's machine.

Two accounts hold everything:

- **the service account** (replaychess007): Vercel, Neon (new project), Clerk, Cloudflare (DNS, R2, Email Routing),
  Sentry, PostHog, OpenRouter, Resend, UptimeRobot (or Better Stack), the GitHub organisation's secrets. Dashboards are
  opened in ego-browser, which is signed in as it.
- **the owner's personal account**: the payment provider (Polar: the sandbox and production organizations
  `replay-chess`), the old Vercel project and the old Neon project. Dashboards in Claude in Chrome.

The domain `playchess.tech` is registered at the registrar named in `CLAUDE.local.md`, under a third account (also there).

Every step below is the owner's (stage B). Claude may prepare a command or read a dashboard; it never changes an account
setting, buys a plan or enters a value. Each step names the preflight check (`launch.md` §3) that verifies it.

## 1. Accounts and what they hold

| Service | Account | Production objects | Verified by |
|---|---|---|---|
| Registrar (named in `CLAUDE.local.md`) | registrar account (2FA) | `playchess.tech`: renewed ≥ 2 years, auto-renew on, registrar lock on | P0 (RDAP) + owner tick |
| Cloudflare | service account | zone `playchess.tech` (DNS only except `media`); R2 buckets; Email Routing (`hello@`, `careers@`); DNS API token | P7, P9 |
| Vercel | service account, team on **Pro** | projects `replay-chess-dev` (branch `dev`) and `replay-chess` (production branch `main`, Preview branch `launch`); Edge Config store `replay-ops`; Firewall rules | P1, P8, P14, P16, P21 |
| Neon | service account | project `replay-chess`, branch `production` on **Launch**, 7-day history, spend alert; roles `replay_app`, `replay_realtime`, `replay_worker`, `replay_backup`; a separate Free project for dev/E2E | P3, P17 |
| Clerk | service account (workspace) | production instance (transferred, Path T) and the development instance | P5 |
| Payment provider (Polar) | owner's personal account | account review and written acceptable-use confirmation, production products, webhook endpoint, organization settings | P6 |
| OCI | tenancy (PAYG, quotas, $1 budget alert) | boxes `replay-chess` (socket) and `replay-chess-worker` (worker); `replay-chess-dev` | P10, P26 |
| Sentry | service account | projects `replay-chess-web`, `replay-chess-websocket`, `replay-chess-worker`; alert rules; cron monitors `worker-backup`, `housekeeping` | P11 |
| UptimeRobot (or Better Stack, OD-9) | service account | monitors Website, Landing, Game server, Coaching engine, Media (+ dev); status page `status.playchess.tech` | P11 |
| PostHog | service account | one project (`app_env` separates environments); rollout flags at 100 % for production; internal-users filter; "Launch hypercare" dashboard | — (§3) |
| OpenRouter | service account | one key per environment with a credit limit: dev, CI, prod web, prod worker | P26 |
| Resend | service account | sending domain `playchess.tech` (`send.` + `resend._domainkey`); plan (OD-20) | P12 |
| GitHub | the organisation | environment `production` (required reviewer: the owner; branch `main` only); secrets and variables (§2); labels; branch protection | P25 |
| Google Search Console | service account | property `playchess.tech`; sitemaps | — |
| Old stack | owner's personal account | old Vercel project (freeze rules, the second `_vercel` token), old Neon project (read-only after the point of no return), the AWS instance of the old socket | P14 |

## 2. Where each production setting lives (names only)

| Place | Names |
|---|---|
| Vercel `replay-chess` Production env | `NEXT_PUBLIC_APP_ENV`, `APP_ENV`, `DATABASE_URL` (`replay_app`, pooled), `CLERK_SECRET_KEY`, `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_WEBHOOK_SIGNING_SECRET`, the Clerk URL names (`NEXT_PUBLIC_CLERK_SIGN_IN_URL`, `…_SIGN_UP_URL`, `…_SIGN_IN_FALLBACK_REDIRECT_URL`, `…_SIGN_UP_FALLBACK_REDIRECT_URL`, `NEXT_PUBLIC_AUTH_APPLE`), the payment provider block (§4), `BILLING_PAYWALL`, `SOCKET_TOKEN_SECRET`, `INTERNAL_API_SECRET`, `CRON_SECRET`, `NEXT_PUBLIC_WEBSOCKET_URL`, `ANALYSIS_WORKER_URL`, `WS_INTERNAL_URL`, `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_MEDIA_URL`, `PUZZLE_SHARD_BASE_URL`, `R2_*`, `OPENROUTER_API_KEY`, `COACH_LLM_PROVIDER` (`openrouter`), `COACH_CHAT_MODEL`, `COACH_TEXT_MODEL`, `COACH_CHAT_FALLBACK_MODELS`, `COACH_TEXT_FALLBACK_MODELS`, `COACH_OPENROUTER_PROVIDER_PREFS`, `COACH_MODEL_PRICES`, `COACH_EFFORT`, `COACH_DAILY_BUDGET_FLOOR_USD`, `COACH_BUDGET_PER_MEMBER_USD`, `COACH_DAILY_BUDGET_MAX_USD`, `LICHESS_CLIENT_ID`, `SIGNED_COOKIE_SECRET`, `HASH_PEPPER`, `RATE_LIMIT_IP_PEPPER`, `ACCOUNT_DATA_KEYS`, `UNSUBSCRIBE_SECRET`, `PUSH_CLICK_SECRET`, `RESEND_API_KEY`, `EMAIL_FROM`, `SUPPORT_INBOX`, `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `NEXT_PUBLIC_POSTHOG_KEY`, `POSTHOG_FEATURE_FLAGS_KEY`, `POSTHOG_HOST`, `NEXT_PUBLIC_SENTRY_DSN`, `SENTRY_DSN`, `SENTRY_AUTH_TOKEN`, `EDGE_CONFIG`, `MAINTENANCE_MODE`, `NEXT_PUBLIC_STATUS_URL`, `NEXT_PUBLIC_CONSENT_BAR` (`on`), `NEXT_PUBLIC_PUBLIC_V3` (`on`), `NEXT_PUBLIC_PWA_V3` (`on`: the v3 service worker carries the legacy eviction), `MIDDLEWARE_MEMBER_GATE`, `EDGE_DOC_LIMIT`, `NEXT_PUBLIC_LAUNCH_EDGE` (`on` at go-live), `LEARN_PUBLIC_V3` (`on`: P8's public catalogue, its uuid/cuid → slug 308s and the `/try` redirect; URL parity fails without it), `CSP_REPORT_URI` (the Sentry project's security-report endpoint; the report-only CSP needs it), `CSP_ENFORCE` (unset until the T+7 d review, then `on`), `OPS_FRESHNESS` (`on`); Phase 12 (added at the Phase 13 merge onto dev): `TOURNAMENT_INVITE_SECRET` (fresh, ≥ 32 characters, one per environment), `TOURNAMENT_MAX_PLAYERS` (optional, 64; 256 only after O12-15), `ADMIN_HEALTH_TIMEOUT_MS` (optional); the coach engine lane (dev fix rounds): `COACH_ENGINE_TIMEOUT_MS`, `COACH_WHATIF_NODES` (both optional). `NEXT_PUBLIC_MEDIA_URL` must be set at **build** time (Phase 12 inlines public portraits) |
| Vercel `replay-chess` Preview env, branch `launch` only | the same names with the lane's values (rehearsal branch `DATABASE_URL`, provider **test** keys, `NEXT_PUBLIC_WEBSOCKET_URL` / `ANALYSIS_WORKER_URL` / `WS_INTERNAL_URL` on `ws-next`, `NEXT_PUBLIC_SITE_URL` on `next.`, the rehearsal Clerk webhook secret), plus `PRELAUNCH_ALLOWLIST` (Clerk user ids of the owner and the smoke account) and optional `PRELAUNCH_HOST` |
| `WS_ENV_FILE` (socket box `.env`) | `APP_ENV`, `DATABASE_URL` (`replay_realtime`, pooled), `SOCKET_TOKEN_SECRET`, `INTERNAL_API_SECRET` (ring `ws` first; accepts `web`, `wk`, `ops`), `WEB_APP_URL`, `ALLOWED_ORIGINS` (`next.` until T+30 d), `PROTOCOL_V1=off`, `WS_HOST`, `WS_ALT_HOST`, `WS_PRIVATE_BIND`, `WORKER_UPSTREAM` (`10.42.0.30:3003`), `ANALYSIS_WORKER_URL`, `DRAIN_NOTICE_SECONDS`, `TOURNAMENT_ENGINE` (`on`, Phase 12; needs `WEB_APP_URL`; optional tuning `TOURNAMENT_PAIR_TICK_MS`, `TOURNAMENT_PAIR_BATCH`, `TOURNAMENT_RESYNC_MS`, `TOURNAMENT_POOL_GRACE_MS`), `POSTHOG_PROJECT_KEY`, `SENTRY_DSN`; never `COMPOSE_PROFILES` or `WORKER_IMAGE` (the deploy refuses them). Template: `deploy/oci/.env.socket.example` |
| `WORKER_ENV_FILE` (worker VM `.env`) | `APP_ENV`, `WORKER_DATABASE_URL` (`replay_worker`), `BACKUP_DATABASE_URL` (`replay_backup`, direct host), `INTERNAL_API_SECRET` (ring `wk` first; accepts `ws`, `webwk`, `opswk`; never `web`/`ops`), `WS_INTERNAL_URL`, `WEB_APP_URL`, `OPENROUTER_API_KEY` (the worker's own key), the `COACH_*` model and budget names, `REVIEW_LLM_TEXT`, `WEAKNESS_JOBS_ENABLED`, `BANK_EXTRACT_ENABLED`, `BACKUP_ENABLED=true`, `BACKUP_PREFIX=neon/production`, `BACKUP_AGE_RECIPIENT`, `R2_BACKUP_BUCKET`, `R2_BACKUP_ACCESS_KEY_ID`, `R2_BACKUP_SECRET_ACCESS_KEY`, `R2_BACKUP_ENDPOINT`, `R2_*` (media, exports), `RESEND_API_KEY`, `EMAIL_FROM`, `VAPID_PRIVATE_KEY`, `HASH_PEPPER`, `ACCOUNT_DATA_KEYS`, `UNSUBSCRIBE_SECRET`, `PUSH_CLICK_SECRET`, `POSTHOG_PROJECT_KEY`, `POSTHOG_PERSONAL_API_KEY`, `SENTRY_DSN`. Template: `deploy/oci/.env.worker.example` |
| GitHub environment `production` | secrets `PROD_DIRECT_URL`, `NEON_API_KEY`, `VERCEL_TOKEN`, `VERCEL_AUTOMATION_BYPASS_SECRET`, `OCI_HOST`, `OCI_WORKER_HOST`, `OCI_SSH_KEY`, `WS_ENV_FILE`, `WORKER_ENV_FILE`; variables `NEON_PROD_PROJECT_ID`, `NEON_PROD_BRANCH_ID`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID` |
| GitHub repository | secrets `SENTRY_RELEASE_TOKEN`, `POSTHOG_PERSONAL_API_KEY`, `PROD_SMOKE_STORAGE_STATE`, `OPENROUTER_PROVISIONING_KEY`, `OPENROUTER_API_KEY_CI` and the other names in `ops-weekly.yml`'s header; variables `SENTRY_ORG`, `SENTRY_PROJECT_WEB`, `NEON_PROD_PROJECT_ID` and `NEON_PROD_BRANCH_ID` (also here: `ops-weekly.yml` has no `environment` and reads them only from repository variables), `POSTHOG_PROJECT_ID`, `POSTHOG_API_HOST`, `PROD_SMOKE_BASE_URL`, `PROD_WS_ORIGIN`, `PROD_SMOKE_SCHEDULE` (`on` from T+60 min to T+14 d); labels `db-contract`, `enum-staged`, `prod-smoke`, `restore-drill`, `ops-report`; dev deploy secrets `OCI_DEV_HOST`, `WS_DEV_ENV_FILE`, `WORKER_DEV_ENV_FILE` |
| Owner's laptop | `~/replay-launch/launch.env` (`launch.md` §1), `~/.ssh/oci_deploy`, the age private key (password manager only), `launch/preflight-ticks.local.json` (gitignored), the ops tokens `SENTRY_ALERTS_TOKEN`, `UPTIMEROBOT_API_KEY` / `BETTERSTACK_API_TOKEN`, `CLOUDFLARE_DNS_TOKEN` |

The full list with services, environments and value sources is `ops/env/manifest.ts`; `check-env.ts` compares it with
the code, `turbo.json`, the OCI examples and names-only exports. Names that must be **absent** in production
(`FORBIDDEN_IN_PRODUCTION`) and the retired aliases (`RETIRED_ALIASES`, including `ANTHROPIC_API_KEY`) are listed there.

## 3. Owner steps (WP-A, plan §13.3 A1–A7, and the verifications)

Each step: when, what, the names it produces, and the check.

### A0 · Verify the Phase 1 owner tasks (T−21 d)

1. **Domain** (D21): the registrar → `playchess.tech` → renew for ≥ 2 years, auto-renew on, registrar lock on, 2FA on the
   account. Check: preflight `--stage t-21d` P0 (RDAP expiry ≥ launch + 730 d, `clientTransferProhibited`) + ticks
   `P0.registrar-auto-renew`, `P0.registrar-2fa` (`preflight.ts --list-ticks` lists every tick id).
2. **OCI PAYG + quotas + $1 budget alert** (D18): `scripts/ops/oci-quotas.sh --check --live` (read-only; `--apply` only
   if they are missing). Check: P26.
3. **Dev Neon project** (plan §6.7): dev and E2E branches in their own Free project; every dev connection string points
   there. If not: the fallback of plan §6.7 (owner, before R#0), ending with deleting the old `dev` branch of the
   production project (type: `I am deleting the Neon branch dev of project replay-chess, which is not production`).
   Check: P17.
4. **`CLAUDE.local.md`** on the owner's machine with the environments, ids and accounts; the repository's `CLAUDE.md`
   rules only (OD-13; the proposed texts are with the Phase 13 hand-back for review). Check: P20.

### A1 · Vercel Pro, project `replay-chess`, env, the `next.` lane (T−21 d … T−10 d)

1. Team → Billing: **Pro** (D17, hard blocker: the live site already charges). Skew Protection on; a spend cap.
2. New project `replay-chess` from the repository: root directory `apps/web`, Node 24.x, region `iad1` (from
   `apps/web/vercel.json`), production branch `main`, ignored build step: build only `main` and `launch`;
   `apps/web/vercel.json` already disables Git deployments of `main` (`release-prod.yml` deploys production). Deployment
   Protection "Standard" on previews.
3. Production env and the `launch` Preview env as in §2; Sensitive on every secret. Export the names
   (`vercel env ls production` → names only) and run `check-env.ts --no-code --no-oci --vercel-names <file>`.
4. Domain `next.playchess.tech` on Git branch `launch` (the CNAME through `dns.ts`, `launch.md` §4 e).
5. Cron Jobs: disabled from T−1 d until window step 19.
6. Firewall: P11's three rules, plus a rate rule for the host `next.playchess.tech`.
7. Edge Config store `replay-ops` (production) connected to `replay-chess`: `{ notice, flags: { auth_custom_flows: true } }`
   (per the variant). Its connection string → `EDGE_CONFIG`.

Check: P1, P8, P14, P16, P21; `https://next.playchess.tech` serves the `launch` branch.

### A2 · Neon (T−21 d)

1. Project `replay-chess` → plan **Launch**; spend alert at the owner's amount; history (restore) window **7 days**.
2. Roles (`create_postgres_role` in the console or API generates the passwords): `replay_app`, `replay_realtime`,
   `replay_worker`, `replay_backup`; the passwords go into the connection strings of §2 and into `APP_PASSWORD`,
   `RT_PASSWORD`, `WK_PASSWORD`, `BK_PASSWORD` for `apply-roles.ts --stage t-3d` (`launch.md` §4 i).
3. During hypercare: compute always on at 0.25 CU, autoscaling to 1 CU; back to scale-to-zero at T+7 d
   ([`neon-quota.md`](neon-quota.md)).

Check: P3, P17.

### A3 · Clerk (T−21 d transfer; T−7 d settings)

1. Path T (OD-1): transfer the production instance's application into the service account's workspace (keys, domains,
   users and settings are unchanged by a transfer). Path N only if the transfer is impossible.
2. Settings: session token template `{"md": "{{user.public_metadata}}", "ini": "{{user.first_name}}", "usn":
   "{{user.username}}"}`; paths `/sign-in`, `/sign-up`, after sign-in `/home`, after sign-up `/onboarding`; e-mail
   verification by code; bot and attack protection on; Google OAuth with production credentials; allowed origins
   `https://www.playchess.tech`, `https://playchess.tech`, `https://next.playchess.tech` (the last removed at T+30 d).
3. A **fresh** secret key for `replay-chess` (T−7 d) → `CLERK_SECRET_KEY`; the old project's key stays until T+30 d.
4. Webhooks: only the rehearsal endpoint `https://next.playchess.tech/api/webhook/clerk` before the window; the
   production endpoint is created in window step 14.
5. The leaked development key from the old `k8s/` folder is revoked (preflight P20 checks the history with gitleaks).

Check: P5, P20.

### A4 · Payment provider live readiness (T−21 d account review; T−10 d products)

Polar's production organization: account review passed (business details, identity check, payout account; up to 14
days) and Polar's written confirmation that the coaching product is within its acceptable-use policy (T−21 d, plan risk
R8); the three production products (monthly US$5.00 and yearly US$50.00 with a 7-day trial, lifetime US$200.00
one-time; one fixed USD price each, tax-inclusive); the organization settings (default tax behaviour inclusive, one
subscription per customer); the webhook endpoint `https://www.playchess.tech/api/webhook/billing` (API version 2027-01,
the 20 events); `BILLING_RETURN_ORIGIN` = `https://www.playchess.tech` (checkouts return to `/checkout/activating`).
The commands, names and the exact settings: [`launch.md`](launch.md) §13 "Provider specifics: Polar"; day-to-day
operations: [`billing.md`](billing.md).

Check: P6 (env facts, the read-only reads with `POLAR_PREFLIGHT_READ_TOKEN` or their manual ticks, owner ticks, the
env-name check).

### A5 · Verify renewal and lock, PAYG and quotas, `CLAUDE.local.md`

See A0 items 1, 2 and 4. Check: P0, P10, P20.

### A6 · R2 and media (T−10 d, unless Phase 5 did it)

1. Buckets: `replay-chess-media` (public through the custom domain), `replay-backups` (private), `replay-backups-dev`
   (private), `replay-uploads`, `replay-exports`.
2. Lifecycle rules: `replay-backups`: `neon/production/daily/` 14 d, `neon/production/weekly/` 28 d, `legacy/` 30 d,
   `neon/production/tmp/` 1 d; `replay-exports`: 7 d.
3. Bucket lock (if the plan has it, Q12): `replay-backups` `daily/` 14 d, `weekly/` 28 d, `legacy/` 30 d.
4. Custom domain `media.playchess.tech` on `replay-chess-media` (proxied; created by R2) and a Transform Rule on that host
   adding `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; img-src 'self'; media-src 'self'`.
5. Scoped API tokens: one per bucket scope; the backup token Object R/W on `replay-backups` only → `R2_BACKUP_*`.
6. Uploads: the media (`apps/web/scripts/upload-media.ts`) and the puzzle shards to the production bucket (Phase 5 D-17);
   `/health.txt` for the Media monitor.
7. `age-keygen` (offline) for the backups: the public key → `BACKUP_AGE_RECIPIENT`; the private key into the password
   manager only.

Check: P7.

### A7 · Edge Config, Resend, OpenRouter, uptime, Sentry, PostHog, DNS token (T−10 d … T−3 d)

1. Edge Config: A1 item 7.
2. Resend: domain `playchess.tech` (records `send` MX/TXT and `resend._domainkey` through `dns.ts`); plan per OD-20 (Pro
   for the launch month if the user count at T−14 d is above 140); a test mail to the service account's inbox passes
   SPF, DKIM and DMARC. Names: `RESEND_API_KEY`, `EMAIL_FROM`, `SUPPORT_INBOX`.
3. OpenRouter (not Anthropic): four keys (dev, CI, prod web, prod worker), each with a monthly credit limit ≈ 2× the
   expected spend; models chosen by env (`COACH_CHAT_MODEL`, `COACH_TEXT_MODEL`, fallbacks); `COACH_LLM_PROVIDER=openrouter`
   in production (`mock` is forbidden there).
4. Uptime: UptimeRobot if its free plan allows commercial use and the custom-domain status page (Q9, Q10), else Better
   Stack. `pnpm tsx scripts/ops/uptimerobot.ts --check --env production`, then `--apply` with `OPS_APPLY=1`
   ([`monitoring.md`](monitoring.md)); status CNAME through `dns.ts`.
5. Sentry: three projects (DSNs → `NEXT_PUBLIC_SENTRY_DSN`, `SENTRY_DSN` per service); `pnpm tsx scripts/ops/sentry-alerts.ts
   --check --env production`, then `--apply`; cron monitors `worker-backup` (daily 21:00 UTC, margin 60 min) and
   `housekeeping`; a forced test error per project e-mails the owner.
6. PostHog: production flags at 100 % with an `app_env = production` condition (registry defaults are already `true` for
   production with `NEXT_PUBLIC_LAUNCH_EDGE=on`); the internal-users filter (`is_internal`, `is_synthetic`); the
   "Launch hypercare" dashboard (`pnpm tsx scripts/ops/posthog-dashboard.ts`, `monitoring.md`).
7. Cloudflare API token scoped to Zone.DNS:Edit on `playchess.tech`, expiring at T+7 d → `CLOUDFLARE_DNS_TOKEN` on the
   laptop only. First use: `pnpm tsx scripts/ops/dns.ts get` (no Vercel or Clerk record may be proxied).

Check: P8, P9, P11, P12, P26.

### A8 · OCI production boxes (T−12 d)

`launch.md` §4 c–d: the worker VM (`oci-create-worker.sh`, or `--existing` for Phase 3's VM, OD-22), the socket box
(`setup-server.sh` with `ROLE=socket --firewall`), the security lists (3003 and 3002 from 10.42.0.0/24 only), the GitHub
secrets of §2, the deploy against a rehearsal branch. The dev box gets `WORKER_UPSTREAM=analysis-worker:3003` in
`/opt/replay-chess/.env` when the new Caddyfile lands there. Check: P10.

### A9 · GitHub (T−10 d)

Environment `production` (required reviewer: the owner; deployment branch `main` only) with the names of §2; branch
protection on `main` (PR required, `ci.yml` required, linear history); Dependabot; the labels of §2. The old Vercel
project's Git integration is disconnected before the first merge to `main` (T−1 d). Check: P14, P25.

### A10 · Smoke and owner sessions (T−7 d)

```bash
pnpm --filter web exec tsx scripts/launch/save-session.ts --base https://next.playchess.tech --out ~/replay-launch/owner-state.json
pnpm --filter web exec tsx scripts/launch/save-session.ts --base https://www.playchess.tech --out ~/replay-launch/smoke-state.json --mark-synthetic --apply
```

The smoke account's state (base64) → repository secret `PROD_SMOKE_STORAGE_STATE`; `--mark-synthetic --apply` sets the
PostHog person property `is_synthetic`. The files stay on the encrypted disk.

## 4. Retired at T+30 d (owner, each with its typed line in `launch.md` §10)

Old Neon project, old Vercel project, the AWS EC2 instance of the old socket, the DNS records `next` and `ws-next`, the
`next.` origin in Clerk and `ALLOWED_ORIGINS`, the provider's test endpoint for `next.`, the `launch` Preview env, the old
project's Clerk secret key. The Cloudflare DNS token has already expired at T+7 d.
