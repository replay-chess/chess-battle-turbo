# CLAUDE.md — Project Instructions for Claude Code

## Database Safety Rules (CRITICAL)

### NEVER use `prisma migrate dev` against the production database.
On 2026-03-08 we ran `prisma migrate dev --name add-tournament-description` on a production Neon database that had schema drift (changes applied via `db push` that weren't in the migration history). Prisma detected the drift, **dropped all tables**, and recreated them from scratch — destroying all production data (104 users, 378 games, 3,641 openings, 51 legends, 18 tournaments, and more). The data was recovered from a Neon preview branch snapshot, but it was a close call.

**Rules to prevent this from ever happening again:**

1. **Never use `prisma db push`, on any database.** It changes the schema without a migration file, and that drift is what caused the 2026-03-08 wipe. Every schema change is a migration file in `prisma/migrations/`, committed to git and applied with `prisma migrate deploy`.
2. **`prisma migrate dev`**: ONLY for local development databases that can be safely reset. NEVER on prod, staging, or any database with real data.
3. **`prisma migrate deploy`**: The safe command for applying pending migrations to prod. It never resets.
4. **Syncing migration history**: If migrations are out of sync with the actual schema, use `prisma migrate resolve --applied <name>` to mark them as applied — never `migrate dev`.
5. **Before ANY destructive database command**: Always ask the user for explicit confirmation. State clearly: "This command may reset/drop your database. Are you sure?"

### Neon Database Details
**New account (replaychess007@gmail.com), project `replay-chess` (`withered-cake-82837167`, AWS us-east-1)** — the database Replay Chess is moving to:
- `production` branch (`br-shiny-shape-b8lvr0f5`, default): the future prod database. All migrations applied with `prisma migrate deploy`. Empty of user data until the old prod data is copied over.
- `dev` branch (`br-misty-dew-b8wy3a8w`, child of production): local development and E2E. Seeded with `prisma/seed.ts` and `prisma/opening-seed.ts`. Safe to change; `prisma migrate dev` is allowed here only (to create migration files). Never `db push`.
- MCP: `neon-replaychess` (local scope, project-scoped API key "claude-code-mcp").

**Old account (pandit.rohit0007@gmail.com), project `chess_battle`** — still serves the live site today:
- Project: `shy-morning-50748774`
- Main branch: `br-still-brook-a5nutqwh`
- Database name: `prisma_migrate_shadow_db_696341e6-c32e-46e7-8f09-b53758dedd0f`
- Data recovery dump: `/tmp/chess_battle_data_fixed.sql` (may not persist across reboots)

## Monorepo Structure
- `apps/web` — Next.js frontend + API routes
- `packages/` — shared packages
- `perf/k6/` — k6 performance tests

## Build & Test
- Build: `pnpm --filter web build`
- Type check: `pnpm --filter web check-types`
- E2E tests: `cd apps/web && set -a && source .env.test && set +a && npx playwright test`
- Perf tests: see `perf/README.md`

## Tech Stack
- Next.js 15 + React 19, Tailwind CSS 4, Prisma ORM, Clerk auth
- React Compiler enabled — no manual memoization needed
- Socket.io for real-time, Zustand for state

## Accounts and browsers
- Service accounts for Replay Chess are owned by **replaychess007@gmail.com**: Clerk, PostHog, Cloudflare (R2), Sentry, Vercel, and the new Neon account. Use **ego-browser** (ego-lite), which is logged in as that account, for any dashboard work on them.
- **Polar** (polar.sh) belongs to the owner's main email (pandit.rohit0007@gmail.com). Use **Claude in Chrome** for the Polar dashboard (sandbox at sandbox.polar.sh; organization slug `replay-chess`).
- **Always use the "Chess" Chrome profile for any Claude in Chrome activity for Replay Chess** (owner, 2027-01-02), including the Sentry, Cloudflare, Clerk, PostHog, Vercel, Langfuse and Polar dashboards and the app itself. Several Chrome profiles are connected: select the one named "Chess" before the first browser action (`list_connected_browsers`, then `select_browser`; if none is named "Chess", ask the owner to pick it in Chrome). Never use another profile for this project.
- Test the app in a browser with **ego-browser**. Playwright (`apps/web/e2e`) is for the automated e2e regression suite.
- When a browser task is done, close what you opened: in ego-browser call `task.finish({ keep: [] })` (or `page.close()` for extra pages); in Claude in Chrome close your tabs. Idle tabs waste memory.

## Local development and testing
- `apps/web/.env.development.local` (gitignored) overrides `.env.local` for `next dev`: the new account's Neon `dev` branch (safe to change), the Clerk development instance, and the Polar **sandbox** organization. Never point local dev at the prod database.
- `apps/web/.env.test` (gitignored) holds the same plus E2E users A–P (members), Q (used its trial in manual testing) and R (non-member, never had a trial; used by the nonMemberPage fixture). Re-create users with `E2E_LETTERS=... npx tsx e2e/scripts/provision-test-users.ts [--entitle]`.
- Signed-out e2e specs only: `E2E_PUBLIC_ONLY=1 npx playwright test`.
- Implementation plan: `docs/implementation-plan.md`.

## MCP servers
- Every MCP server is configured for this project only, none globally (owner, 2027-01-02).
- Local scope: `neon-replaychess` (new account, project `withered-cake-82837167`), `neon` (old main account, old project `shy-morning-50748774`, read-only), `vercel` (replaychess007).
- Project scope (`.mcp.json`): `sentry`, `posthog`, `cloudflare` (the full Cloudflare API: DNS for playchess.tech and shatranj.tech, Email Routing, R2; replaced the two deprecated `cloudflare-bindings` / `cloudflare-observability` servers on 2026-12-31), `polar`, `polar-sandbox`, `clerk`, `resend`, `blacksmith`. They authenticate with OAuth on first use via `/mcp`; sign in as replaychess007@gmail.com.

## Environments
Work happens on the `dev` branch; `main` is production. Test on dev, then merge to main.

| | dev | production |
|---|---|---|
| Web (Vercel, replaychess007) | project `replay-chess-dev` (its production branch is `dev`) → https://replay-chess-dev-replaychess007-1069.vercel.app | separate `replay-chess` project for `main` (to be created at go-live) |
| WebSocket (OCI, ap-mumbai-1) | instance `replay-chess-dev` 80.225.200.210 → `wss://ws-dev.80-225-200-210.sslip.io` | instance `replay-chess` 132.226.190.10 → `ws-chess.playchess.tech` |
| Database (Neon, replaychess007) | `dev` branch | `production` branch |
| Clerk | development instance | production instance |
| Payments (Polar) | sandbox organization | production organization |
| Telemetry tag | `NEXT_PUBLIC_APP_ENV` / `APP_ENV` = `dev` | `production` |
| Coach LLM (OpenRouter, Phase 7) | key `OPENROUTER_API_KEY` (dev key, credit-limited) in Vercel `replay-chess-dev` and the dev worker env (`WORKER_DEV_ENV_FILE`); `COACH_LLM_PROVIDER=openrouter` | prod web key in Vercel `replay-chess`, prod worker key in `WORKER_ENV_FILE`; `COACH_LLM_PROVIDER=openrouter` |

- Coach LLM (Phase 7): **OpenRouter**, not Anthropic (owner, 2026-11-17; `docs/decisions.md` "Phase 7"). One OpenRouter key per environment, each with its own credit limit: dev, CI (GitHub secret `OPENROUTER_API_KEY_CI`, nightly live smoke only, skipped without it), prod web, prod worker. Models by env only: `COACH_CHAT_MODEL`, `COACH_TEXT_MODEL` (any OpenRouter model id; never hard-coded), optional `COACH_CHAT_FALLBACK_MODELS`, `COACH_TEXT_FALLBACK_MODELS`, `COACH_OPENROUTER_PROVIDER_PREFS`, `COACH_MODEL_PRICES`. Local runs, `.env.test`, k6 and CI use `COACH_LLM_PROVIDER=mock` (it refuses to start in production). The worker writes review text only with `REVIEW_LLM_TEXT=on`. Never print key values.
- LLM tracing (owner, 2026-12-31; `docs/decisions.md` "Langfuse"): **Langfuse Cloud** (Hobby, 50k units a month) holds the coach's prompts and answers; Sentry and PostHog still get no text. One Langfuse project (key pair) per environment: `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` and `LANGFUSE_BASE_URL` (default `https://us.cloud.langfuse.com`; an EU project needs `https://cloud.langfuse.com`) in Vercel (`replay-chess-dev`, `replay-chess`) and in the worker env files (`WORKER_DEV_ENV_FILE`, `WORKER_ENV_FILE`). Off without both keys and always off for `COACH_LLM_PROVIDER=mock`; optional `LANGFUSE_SAMPLE_RATE` (0-1), `LANGFUSE_TRACING=off` (kill switch). Code: `apps/web/lib/coach/langfuse.server.ts`, `apps/analysis-worker/src/obs/langfuse.ts`. Never print key values.
- OCI: both instances are VM.Standard.A1.Flex, 1 OCPU / 6 GB, 50 GB boot — inside the Always Free allowance (4 OCPU / 24 GB / 200 GB total). Never resize or add instances beyond that; nothing on Oracle should cost money. The `oci` CLI on this machine is configured (API key) for the tenancy.
- Vercel builds: **always use the standard build machine.** Both projects (`replay-chess`, `replay-chess-dev`) are pinned to `buildMachineSelection: fixed`, `buildMachineType: standard`. Never switch them to elastic, enhanced or turbo, and never start a build on a larger machine, even once: the owner said on 2026-12-31 that big build machines cost too much. If a build runs out of memory, reduce the build's memory use instead (see the notes in `apps/web/next.config.js`).
- CI runners: every workflow runs on **Blacksmith** (GitHub App `blacksmith-sh` on the `replay-chess` org; 3,000 free minutes a month, then paid). Use `blacksmith-2vcpu-ubuntu-2404` for light jobs, `blacksmith-4vcpu-ubuntu-2404` for build and Playwright jobs, `blacksmith-2vcpu-ubuntu-2404-arm` for the arm64 socket image; Docker builds use `useblacksmith/setup-docker-builder` and `useblacksmith/build-push-action`. Never `ubuntu-latest`.
- **Dev CI/CD is off (owner, 2026-12-31: "disable dev ci/cd we will just run prod ci").** A push or pull request to `dev` starts no GitHub workflow, and no workflow runs on a schedule against `dev`: `ci.yml` and `coach.yml` run on pull requests to `main` only; `deploy-oci.yml`, `post-deploy-dev.yml`, `nightly.yml` and `coach-live.yml` are manual (`workflow_dispatch`) only. Do not re-add `dev` triggers or schedules. Run tests locally before pushing. Vercel still builds the dev site from `dev` (that is Vercel's git integration, not a workflow).
- **Run the CI checks locally before every push to `dev` (owner, 2026-12-31: "we will run the ci/cd on local before pusing to dev").** Nothing checks a `dev` push on GitHub any more, so do not push until these pass on the commit being pushed (run them with `env -u DATABASE_URL -u DIRECT_URL` so no test reaches a remote database):
  - Run `scripts/ci/local-verify.sh`: it is the `verify` job of `ci.yml` (secrets scan, types, unit tests, ops tests, env manifest, lint, lint delta, licence gate, Prisma drift gate against a throwaway local Postgres, OpenAPI, web build, service worker checks, bundle budget, Caddy routes) on CI's Node major (22; this Mac's default Node is newer, and a test that passed on it failed on CI on 2026-12-31). Every step must say `ok`. `--only <steps>` reruns named steps after a fix; `--no-build` is for changes that cannot affect the web bundle.
  - For a change that touches the database layer, server routes, the socket or the worker: `scripts/ci/local-integration.sh` must also pass. It is the `integration` job of `ci.yml` (migrate and seed, catalogue pipelines, database roles, hot-query gates, every package's `test:int`, the perf-archive seed and its suites, the P6 volume gate) against a throwaway Postgres 17 container it starts and removes; each package's `test:int` is its own step, with pass/fail counts in the summary. `--only <steps>` with `--keep-db` reruns named steps on the database of an earlier `--keep-db` run.
  - For a change to pages or flows: the affected Playwright specs against a local database (see "Build & Test")
  - Say in the push report which of these ran and what failed. A known local-only failure (missing gitignored engine files, the remote-database guard on device tests) is named, not hidden.
  - The deploy half: when the push changes the socket, the worker or a shared package, start the dev deploy by hand afterwards (next line) so the dev box matches the dev site.
  - Production: the owner tests on dev by hand, then a pull request `dev` → `main` must pass CI before it is merged and deployed.
- WebSocket deploys: `.github/workflows/deploy-oci.yml` — started by hand for dev (`gh workflow run deploy-oci.yml --ref dev -f environment=dev`; secrets `OCI_DEV_HOST`, `WS_DEV_ENV_FILE`); prod (`OCI_HOST`, `WS_ENV_FILE`) through `release-prod.yml`, which is manual only since 2027-01-01: a merge to `main` deploys nothing and runs no migration. SSH: `ssh -i ~/.ssh/oci_deploy deploy@<ip>`.
- Domain playchess.tech: registered at Hostinger (account anestheticcoder007@gmail.com, auto-renew OFF, expires 2027-02-02). Nameservers moved on 2026-11-01 to the replaychess007 Cloudflare account (jacqueline/jimmy.ns.cloudflare.com); the zone mirrors the old one exactly (22 records, all DNS only — never proxy the Vercel/Clerk records). The domain is reserved for production; dev uses the .vercel.app and sslip.io addresses.
- **Production site (owner, 2026-12-31): `https://www.playchess.tech` is the primary address** ("our primary domain will be playchess.tech only; shatranj is just for an Indian feel"). `playchess.tech` (apex) redirects to `www` by an app rule (`apps/web/config/redirects/p00-legacy.mjs`), so in Vercel `www.playchess.tech` must be the non-redirect domain (setting the apex as primary makes a redirect loop). Vercel project `replay-chess`; Clerk production instance on `playchess.tech` (`clerk.playchess.tech`); Polar webhook and Clerk webhook point at `www.playchess.tech`. The old Clerk app that held playchess.tech was deleted on 2026-12-31 at the owner's request.
- Production web deploys are built on the owner's Mac and uploaded prebuilt: `~/.config/replay-chess/secrets/prod/deploy-prod-local.sh` (`vercel build --prod` + `vercel deploy --prebuilt --prod`). Reason: Sentry source maps do not fit Vercel's standard 8 GB builder. A Mac build makes Vercel run the functions on arm64, so the Prisma client must carry `linux-arm64-openssl-3.0.x` (and `rhel-openssl-3.0.x`) in `binaryTargets` — without it every database call fails at runtime while `/api/health` still says ok.
- Domain shatranj.tech: registered at GoDaddy; nameservers moved on 2026-12-31 to the same replaychess007 Cloudflare account (jacqueline/jimmy.ns.cloudflare.com). All records DNS only — never proxy the Vercel/Clerk/ws records. It is NOT the main site: `shatranj.tech`, `www.shatranj.tech`, `shatranj.life` redirect (308) to the main site. Still in use on it: `ws.shatranj.tech` (the production socket/worker box 129.154.246.5) and Resend sending (`hello@shatranj.tech`).
- Email: both playchess.tech and shatranj.tech use Cloudflare Email Routing (replaychess007 account) and forward to replaychess007@gmail.com. Named rules: hello@, help@, careers@playchess.tech and hello@, help@shatranj.tech. Catch-all is ON for both domains since 2026-12-31 (owner: any email to either domain must be received). The app's public support address is help@playchess.tech (`NEXT_PUBLIC_SUPPORT_INBOX`).
