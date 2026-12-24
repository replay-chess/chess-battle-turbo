# Launch runbook (production cutover)

Phase 13 plan §8 (the launch procedure), §6.2–§6.5 (the data path), §7.8 (DNS), §7.9 (environment), §8.10 (rollback),
§8.11 (hypercare), §8.12 (gates). This file replaces the retired `deployment.md`. It is the window table of plan §8.3 with
the exact commands of the scripts that were built, the timings of the local rehearsals, and the owner's confirmation
line before every destructive step.

Actors: **O** = the owner (dashboards in ego-browser as replaychess007; the old Vercel account and the payment provider's
dashboard in Claude in Chrome); **C** = Claude running a script in the owner's launch shell; **GA** = GitHub Actions.

Rules that hold for every step:

- **Never `prisma db push`, on any database. Never `prisma migrate dev` on anything but a throwaway local Docker
  Postgres.** Production receives migrations only through `prisma migrate deploy` (here: `pg-tools.ts migrate`, which runs
  exactly that). Every schema change is a committed folder in `packages/db/prisma/migrations/`.
- Every script is a **dry run by default**. A write needs `--apply` (or the documented write flag), a host the launch guard
  admits (loopback, or listed exactly in `LAUNCH_ALLOWED_HOSTS` / `BACKFILL_ALLOWED_HOSTS`), and for a `*.neon.tech` host
  the flag `--i-am-in-the-window`. Run the dry run first, read it, then run the same line with the write flag.
- **Destructive steps**: the owner types the line shown as "Type before …" in the session, word for word, before Claude
  runs the command. No line, no command. Where a script asks for its own confirmation (`apply? (yes)`, a typed line),
  that is answered as well; the two do not replace each other.
- Names only: this file, the scripts and their output name environment variables, never values. Values live in the
  owner's password manager and in `~/replay-launch/launch.env` (on the encrypted disk image, §1). Never paste a value
  into the chat, an issue, a commit or a log.
- Payments go through the provider-neutral billing module (`apps/web/lib/billing/providers`, `billingProvider()`; the
  provider is Polar since the billing provider move, `docs/runbooks/billing.md`). Everything specific to the provider is
  in §13 "Provider specifics: Polar". The coach LLM is OpenRouter
  (`OPENROUTER_API_KEY` per environment, models by env), never Anthropic.

Contents: [0 Runbook index](#0-runbook-index) · [1 The launch shell](#1-the-launch-shell) ·
[2 Variant](#2-variant-d20) · [3 Preflight](#3-preflight-81) · [4 Calendar](#4-calendar-before-the-window-82) ·
[5 Rehearsals](#5-rehearsals-and-drills-89) · [6 G0](#6-gono-go-g0) · [7 The window](#7-the-window-83) ·
[8 Transit path](#8-transit-path-when-the-old-schema-drifted-84) · [9 Gates G1-G3](#9-gates-g1g3-812) ·
[10 Hypercare](#10-hypercare-and-retirement-811) · [11 Contract steps](#11-contract-steps-after-launch-66) ·
[12 Timings](#12-timings-from-the-local-rehearsals) ·
[13 Provider specifics](#13-provider-specifics-polar) ·
[14 Phase 12 touchpoints](#14-phase-12-touchpoints-adapters-ad-1ad-5)

## 0. Runbook index

| Runbook | When |
|---|---|
| `launch.md` (this file) | T−21 d … T+30 d |
| [`rollback.md`](rollback.md) | the R0–R4 ladder (§"Launch rollback ladder"), the service-worker kill switch, auth, maintenance |
| [`restore-from-backup.md`](restore-from-backup.md) | nightly backups, the restore drill, R4 data restore |
| [`maintenance.md`](maintenance.md) | `notice:set` / `notice:clear` (P11) |
| [`monitoring.md`](monitoring.md) | Sentry rules, uptime monitors, the status page, the PostHog hypercare dashboard |
| [`incident.md`](incident.md) | something is broken in production |
| [`rotate-secrets.md`](rotate-secrets.md) | every 180 days, or at once on exposure |
| [`neon-quota.md`](neon-quota.md) | Neon compute, storage or egress near a limit |
| [`accounts.md`](accounts.md) | what is set where (accounts, plans, projects; names only) |
| [`socket-restart.md`](socket-restart.md), [`worker-down.md`](worker-down.md), [`queue-backlog.md`](queue-backlog.md) | the OCI boxes |
| [`account-deletion.md`](account-deletion.md), [`weakness.md`](weakness.md), [`weakness-baseline.md`](weakness-baseline.md) | product operations |

## 1. The launch shell

Every command below runs **from the repository root** of a checkout at the launch SHA, on the owner's laptop, after
`pnpm install --frozen-lockfile` and `pnpm --filter @repo/db generate`.

1. The encrypted working directory (plan §11.4; dumps hold PII and never enter the repository):

   ```bash
   hdiutil create -size 2g -encryption AES-256 -type SPARSE -fs APFS -volname replay-launch ~/replay-launch.sparseimage   # once
   hdiutil attach ~/replay-launch.sparseimage -mountpoint ~/replay-launch
   ```

2. PostgreSQL 17 client tools and age (`brew install postgresql@17 age`); `pg_dump --version` must say 17.x.
3. `~/replay-launch/launch.env` (mode 600), written by the owner from the password manager, loaded without printing:

   ```bash
   chmod 600 ~/replay-launch/launch.env && set -a && . ~/replay-launch/launch.env && set +a
   ```

   | Name | What |
   |---|---|
   | `OLD_DIRECT_URL` | old production, direct host (read-only use; the owner approves each read) |
   | `PROD_DIRECT_URL` | new production branch `production`, direct host, owner role |
   | `TRANSIT_DIRECT_URL`, `DRILL_DIRECT_URL` | the local transit Postgres (§8); a drill database (restore drill) |
   | `LAUNCH_ALLOWED_HOSTS` | comma list: the old and new direct hosts, plus the live-read hosts of preflight (§3) |
   | `BACKFILL_ALLOWED_HOSTS` | the production direct host only, set for the window and unset afterwards |
   | `LAUNCH_PG_DUMP`, `LAUNCH_PG_RESTORE`, `LAUNCH_PSQL` | the 17.x binaries (only when not first on `PATH`) |
   | `HASH_PEPPER` | production value (trial ledger hashes; never rotated) |
   | `INTERNAL_API_SECRET` | the production web's key ring (seed-recurring signs with kid `webwk`; the catalogue purge) |
   | `ANALYSIS_WORKER_URL` | `https://ws-chess.playchess.tech` (or `ws-next` before the DNS flip) |
   | `CLERK_SECRET_KEY`, `CLAIMS_BACKFILL_CONFIRM` | backfill step 13 (Clerk claims) |
   | payment provider block | §13 |
   | `POSTHOG_PROJECT_KEY`, `POSTHOG_HOST`, `POSTHOG_PERSONAL_API_KEY`, `POSTHOG_PROJECT_ID`, `POSTHOG_API_HOST` | alias backfill, annotations |
   | `VERCEL_API_TOKEN`, `VERCEL_TEAM_ID`, `EDGE_CONFIG_ID`, `OCI_HOST` | `notice.ts` (Edge Config + the signed broadcast over ssh) |
   | `CLOUDFLARE_DNS_TOKEN` | `dns.ts` (Zone.DNS:Edit on `playchess.tech` only, expires T+7 d) |
   | `RESEND_API_KEY`, `EMAIL_FROM`, `DATABASE_URL` | `announce.ts` (production, listed in `LAUNCH_ALLOWED_HOSTS`) |

   `OPS_APPLY=1` is exported only for the single command that needs it (`dns.ts --apply`), never in the file.

4. A local transit Postgres, only when the drift check finds drift (§8).

## 2. Variant (D20)

`launch/variant.json` selects `full`, `early` or `launch-a` (OD-21, fixed at T−21 d). Since the Phase 13 merge onto dev
(Phase 12 in the tree) it selects **`full`**, together with `P13_LAUNCH_VARIANT` in `apps/web/lib/flags/registry/p13.ts`
(a test keeps them equal; adapter AD-3). `early` stays the owner's fallback: it lists the same migration folders (Phase
12's three are expand-only and `migrate deploy` applies every folder of the tree), but not backfill B7, the flags
`tournaments-v3` / `admin-v3` or the `@smoke-tournaments` rows, so the legacy tournament pages stay as they are.

**Deploy order (every environment, every release): migrations and role scripts BEFORE code.** The merged web, socket and
worker clients read Phase 12's columns (`games`, `tournaments`, `chess_positions`); on a database without M12 they fail
(found on the Phase 12 merge onto dev, 2026-12-19). `release-prod.yml` runs `db-migrate` (migrate deploy + the
post-migrate role set + check-grants) before `deploy-oci` and `deploy-web`; in the window, steps 7–8 run before step 12
(OCI) and step 14 (the domain). A database at the new schema is safe under the old code (expand-only folders).

**Phase 12's one-way rule (D-P12-30).** From backfill B7 (window step 9, `tournaments`) a legacy tournament has a slug and
is read-only on the legacy pages (`409 arena_managed`); turning `tournaments-v3` off afterwards does NOT bring the legacy
tournament pages back for those rows, and in a production build with the launch switch on, the legacy
`/api/tournament/*` routes are tombstoned (410) by the full variant's rollout whatever the flag says. A bad arena is
rolled back by cancelling it (admin ADM-8e), not by the flag (`rollback.md` "Phase 12 flags").

Each variant's `flags[]` is plan §7.10's list plus P3's `analysis-redirect` (decision P13-D27): it turns the legacy
`/analysis/<ref>` page into the one-hop 308 to `/review/<ref>` that old bookmarks need (owner test row 6).

Not in any variant's list: `review-share` (the public `/r/<code>` share of a review). Plan §7.10 leaves it to the owner
decision P3-Q2 (opt-in per game, 30 days, `noindex`, member opponents masked); the registry keeps it off in production.
Record the decision at T−21 d (preflight tick `P13.review-share-decision`): either it stays off at launch, or it is
turned on in PostHog production after the Privacy text covers public links. Either way, `/r/*` links already made stay
readable (P3 §5.5) (verify-1 re-run N9).

```bash
pnpm --filter web exec tsx scripts/launch/lib/variant.ts --check          # the selected variant: every folder, flag, step exists
pnpm --filter web exec tsx scripts/launch/lib/variant.ts --check --all    # all three
```

## 3. Preflight (§8.1)

27 checks P0–P26; P0 (domain) and P16 (Vercel Pro) are hard blockers. It prints one table and never fixes anything.
Owner ticks (dashboard facts) live in `launch/preflight-ticks.local.json` (gitignored; a tick older than 30 days must be
re-confirmed).

```bash
pnpm --filter web exec tsx scripts/launch/preflight.ts --list-ticks                       # what each owner tick confirms
pnpm --filter web exec tsx scripts/launch/preflight.ts --stage t-21d                      # P0, P16-P20 (local parts only)
pnpm --filter web exec tsx scripts/launch/preflight.ts --stage t-7d                       # everything, local parts only
```

Live run (T−21 d, T−7 d, T−1 d, T−15 min), read-only, with names-only exports of the Vercel production env, the `launch`
Preview env and the rendered OCI env files (`cut -d= -f1 <file> > <names file>` on the box, or `vercel env ls`):

```bash
LAUNCH_LIVE_READS=1 pnpm --filter web exec tsx scripts/launch/preflight.ts --stage t-1d --launch-date <YYYY-MM-DD> \
  --vercel-names ~/replay-launch/vercel-prod.names --preview-names ~/replay-launch/vercel-launch.names \
  --socket-env ~/replay-launch/socket.names --worker-env ~/replay-launch/worker.names \
  --enum-since <last production tag> --i-am-in-the-window
```

`LAUNCH_ALLOWED_HOSTS` for a live run: `rdap.org` and its redirect host, `api.vercel.com`, `console.neon.tech`,
`api.resend.com`, `openrouter.ai`, `api.github.com`, `media.playchess.tech`, `next.playchess.tech`,
`ws-next.playchess.tech`, `status.playchess.tech`, `www.playchess.tech`, `api.cloudflare.com`, `sentry.io`,
`api.uptimerobot.com` (or `uptime.betterstack.com`), and the two Neon direct hosts. Tokens read by the live parts (names):
`VERCEL_API_TOKEN`, `VERCEL_TEAM_ID`, `VERCEL_PROJECT_ID_PROD`, `NEON_API_KEY`, `NEON_PROJECT_ID`, `RESEND_API_KEY`,
`OPENROUTER_API_KEY` (run once per production key: web, worker), `SENTRY_ALERTS_TOKEN`, `UPTIMEROBOT_API_KEY` or
`BETTERSTACK_API_TOKEN`, `CLOUDFLARE_DNS_TOKEN`, optional `GITHUB_TOKEN`, `PR_LABELS`.

The env manifest check is part of P1; it can also run on its own (names only, values never read into output):

```bash
pnpm --filter web exec tsx scripts/launch/check-env.ts                                                  # code vs manifest vs turbo vs the OCI examples
pnpm --filter web exec tsx scripts/launch/check-env.ts --no-code --no-oci --vercel-names ~/replay-launch/vercel-prod.names --environment production
pnpm --filter web exec tsx scripts/launch/check-env.ts --no-code --no-oci --env-file ~/replay-launch/worker.env --service worker --environment production
```

P6's `retired billing` part (security review H1) counts, on `OLD_DIRECT_URL`, the members still entitled through a
retired billing provider (a subscription id or the retired customer column, and no current billing customer). The owner
confirmed there are none; above 0 the row is red. Cancel each at the old provider and end the row, or, only with a
written reason in the window notes, acknowledge the exact count: `--ack-retired-billing=<n>` (a different count is red
again). P6's `deployment env` part (security review L2) reads `APP_ENV`, `POLAR_SERVER` and `BILLING_RETURN_ORIGIN` of
the Vercel `replay-chess` Production env (with `VERCEL_API_TOKEN`, `VERCEL_TEAM_ID`, `VERCEL_PROJECT_ID_PROD`) and judges
them with the app's own guard; without the token it is the manual tick `P6.polar-deployment-env-manual`.

Known reds to clear before G0 (from the stage-A build; each is an owner item in `accounts.md`): P0 (renewal ≥ launch +
730 d, auto-renew), P2 rule 3 (owner tick `P2.rehearsal-0` after rehearsal 0 on the real dump; the local synthetic
rehearsals report `rehearsal: "R0-local"` and deliberately do not count), P13 (legal text), P16 (Vercel Pro), P17 (dev
branch out of the production Neon project, plan §6.7), P18 (`apps/web/THIRD_PARTY.md` gaps), P19 (OD-2,
`images.chesscomfiles.com`), P20 (OD-13 CLAUDE.md split, historical credentials rotated).

## 4. Calendar before the window (§8.2)

| When | Actor | Task (commands below the table) |
|---|---|---|
| T−21 d | O + C | OD-1 … OD-24 answered; variant written (§2). Preflight `--stage t-21d`. Vercel Pro, Neon Launch + 7-day history (`accounts.md`). Clerk transfer (Path T). Old-DB probe (a) and drift check (b); `launch/ASSUMPTIONS.md` A-1 … A-24 confirmed or corrected. Owner confirms the `m10_billing_order` lock-timeout waiver and the admin list. Start the worker-VM retry loop unless it exists (OD-22) |
| T−14 d | C + O | Dev split fallback (plan §6.7) only if P1 slipped. **Rehearsal 0** on the real dump, on a local Docker Postgres 17 (§5.1); rewrite the DRIFT section of `launch/sql/transit-fixups.sql` for the real drift; then tick `P2.rehearsal-0`. OD-20 (Resend plan) from the real user count |
| T−12 d | O + C | OCI worker VM (c) and prod socket box (d); deploy both against a throwaway rehearsal branch |
| T−10 d | O + C | DNS adds (e). Vercel project `replay-chess`, its env (plan §7.9), `next.playchess.tech` on branch `launch`. Edge Config production store. Sentry, uptime monitors, status page (`monitoring.md`). OpenRouter production keys with credit limits. Payment provider live products (§13). URL inventory from the live site (f). Capture the live `sw.js` + precache list and the pre-launch bundle (replace the synthetic fixtures `apps/web/e2e/fixtures/legacy-sw/` and `legacy-bundle/`) |
| T−7 d | O + C | **Code freeze** on `dev`. Clerk production settings and the rehearsal webhook; a fresh Clerk secret key for `replay-chess`. **Rehearsal 1** (§5.2). Capture the R#1 socket image's journals (g) |
| T−5 d, T−4 d | O | Privacy policy and terms final on `next.` (OD-16). Announcement campaign A (h) |
| T−3 d | O + C | **Rehearsal 2** with every drill (§5.3). Roles, settings, default privileges and `pg_stat_statements` on production (i). Status page maintenance scheduled for T … T+60 min. Release PR `dev` → `main` opened **with the `db-contract` label**: the first release has no `prod-*` tag, so `release-prod.yml` diffs from the root commit and sees C3/C3v (`_c3_user_fk_set_null`, `_c3v_validate_user_fks`) as contract migrations of this release; without the label the `mode: launch` run at T−1 d fails its gate. The owner confirms C3/C3v again at window step 6 (verify-1 re-run N7) |
| T−1 d | O + C | Preflight (live). Release PR merged; `release-prod.yml` in `mode: launch` (images pulled with containers stopped, the Vercel production deployment built without a domain). `ws-chess` TTL → 60 s (j). **Cron jobs disabled on `replay-chess`** (Settings › Cron Jobs). Edge Config `notice` = `scheduled` (k). Old Vercel project: Git integration disconnected. Final old full dump as an extra read-only safety copy |
| T−60 min | O | G0 (§6) |

**(a) Old-DB probe** (read-only; the owner approves the read of the old project):

```bash
pnpm tsx scripts/db/apply-roles.ts --url-env OLD_DIRECT_URL --read launch/sql/old-db-probe.sql \
  --out ~/replay-launch/probe-<YYYYMMDD>.txt --i-am-in-the-window
```

**(b) Drift check** against a scratch database at the 17 baseline migrations (built on the local transit server):

```bash
pnpm --filter web exec tsx scripts/launch/lib/pg-tools.ts drift --from old --i-am-in-the-window
```

Exit 0 = no drift; exit 1 lists the drifted columns, tables and indexes → the transit path (§8) is taken in the window.

**(c) OCI worker VM** (`worker-down.md`, `socket-restart.md` describe the boxes):

```bash
scripts/ops/oci-quotas.sh --check --live                 # read-only; --apply only if P1 skipped the quotas
scripts/ops/oci-create-worker.sh                         # dry run: the free-tier arithmetic and the launch command
scripts/ops/oci-create-worker.sh --live                  # + read-only oci listings
scripts/ops/oci-create-worker.sh --apply                 # or --existing <ocid> to re-point P3's VM (OD-22)
ssh -i ~/.ssh/oci_deploy ubuntu@<worker ip> 'sudo ROLE=worker bash -s' < deploy/oci/setup-server.sh
```

Type before `oci-create-worker.sh --apply`:
`I am creating the OCI instance replay-chess-worker (2 OCPU, 12 GB, 50 GB) inside the Always Free allowance`

**(d) Prod socket box**: `ssh -i ~/.ssh/oci_deploy ubuntu@132.226.190.10 'sudo ROLE=socket bash -s -- --firewall' <
deploy/oci/setup-server.sh`, then the security lists (3003 on the worker subnet and 3002 on the socket box, from
10.42.0.0/24 only). Deploy both with `deploy-oci.yml` (`workflow_dispatch`, `environment: production`, `start: true`)
against the rehearsal branch.

**(e) DNS adds** (each a dry run first; the write needs `OPS_APPLY=1` and the typed line the script prints):

```bash
pnpm tsx scripts/ops/dns.ts get                                              # read; flags any proxied Vercel/Clerk record (exit 1)
pnpm tsx scripts/ops/dns.ts set ws-next A 132.226.190.10 --ttl 300
pnpm tsx scripts/ops/dns.ts set next CNAME <value Vercel shows for replay-chess> --ttl auto
pnpm tsx scripts/ops/dns.ts set status CNAME stats.uptimerobot.com --ttl auto     # or the Better Stack target (OD-9)
pnpm tsx scripts/ops/dns.ts set send MX feedback-smtp.us-east-1.amazonses.com --priority 10 --ttl auto
pnpm tsx scripts/ops/dns.ts set send TXT "v=spf1 include:amazonses.com ~all" --ttl auto
pnpm tsx scripts/ops/dns.ts set resend._domainkey TXT "<p=… value from the Resend dashboard>" --ttl auto
OPS_APPLY=1 pnpm tsx scripts/ops/dns.ts set ws-next A 132.226.190.10 --ttl 300 --apply     # then the same for each line
```

The script asks for `apply 1 dns change to playchess.tech` (typed exactly) before each write. `media` is created by R2's
custom-domain setup (proxied), not by this script.

**(f) URL inventory** from the live site (the samples come from the probe):

```bash
LAUNCH_LIVE_READS=1 LAUNCH_ALLOWED_HOSTS=www.playchess.tech \
  pnpm --filter web exec tsx scripts/launch/url-parity.ts inventory --live --samples ~/replay-launch/url-samples.json
```

Commit `launch/url-inventory.json`, compare its groups with `launch/url-inventory.local.json`, then check the lane (never
with `--temporary-ok` or `--clerk-dev`, which are local-only):

```bash
LAUNCH_LIVE_READS=1 LAUNCH_ALLOWED_HOSTS=next.playchess.tech \
  pnpm --filter web exec tsx scripts/launch/url-parity.ts check --base https://next.playchess.tech --report launch/reports/url-parity-next.json
```

Pass: 0 failures over the sitemap URLs. A legend hidden on the new site by `legendMinPositions()` answers 404 (`gone`):
either it gets enough public positions, or its inventory entry carries a documented `removal`. Mark them from the
database the lane serves (read-only), before the check:

```bash
DATABASE_URL=<the rehearsal branch, direct> LAUNCH_ALLOWED_HOSTS=<its host> \
  pnpm --filter web exec tsx scripts/launch/url-parity.ts removals --inventory launch/url-inventory.json --min-positions 8
```

It writes `removal: "legend not listed (D8-15): <n> positions < 8 and no lesson"` (or "hidden by an admin",
"inactive") on those `/legends/<ref>` entries only; review the list (each is a URL the old site had and the new one
drops) and commit it with the inventory. Any other `gone` stays a failure.

**(g) Journals of the R#1 socket image** (fixtures for preflight P23 and `release-prod.yml`'s journal gate; repeat before
every later release with the previous production tag):

```bash
git worktree add ~/replay-launch/prev <previous image tag>
cd ~/replay-launch/prev && pnpm install --frozen-lockfile && \
  pnpm --filter web-socket exec tsx test/fixtures/journals/capture.ts --tag <previous image tag> \
  --out <this repo>/apps/web-socket/test/fixtures/journals
```

It needs `TEST_DATABASE_URL` and `TEST_REALTIME_DATABASE_URL` of a local Docker Postgres.

**(h) Launch emails** (campaign A at T−5/−4 d, B at T+60 min; ≤ 70 a run and a day inside P10's email budget):

```bash
pnpm --filter web exec tsx scripts/launch/announce.ts --campaign a --date "<launch day text>"            # dry run
pnpm --filter web exec tsx scripts/launch/announce.ts --campaign a --date "<launch day text>" --send --i-am-in-the-window
```

The send asks for `send <n> launch emails (campaign a)` typed exactly; it resumes from its cursor the next day. Review
`apps/web/content/emails/launch-{a,b}.txt` and `launch/email-suppress.txt` (hashes with the production `HASH_PEPPER`)
first.

**(i) Roles at T−3 d** (the production branch is still empty; role passwords `APP_PASSWORD`, `RT_PASSWORD`, `WK_PASSWORD`,
`BK_PASSWORD` generated fresh into the password manager and the launch shell):

```bash
pnpm tsx scripts/db/apply-roles.ts --url-env PROD_DIRECT_URL --stage t-3d --i-am-in-the-window            # dry run: the plan
pnpm tsx scripts/db/apply-roles.ts --url-env PROD_DIRECT_URL --stage t-3d --apply --i-am-in-the-window
```

Type before the `--apply` line:
`I am applying the t-3d role set (roles, settings, default privileges, pg_stat_statements) to the Neon branch production of project replay-chess`

Then store `BACKUP_DATABASE_URL` (role `replay_backup`, direct host) in `WORKER_ENV_FILE`.

**(j)** `OPS_APPLY=1 pnpm tsx scripts/ops/dns.ts set ws-chess A 44.222.7.147 --ttl 60 --apply` (typed line as in (e)).

**(k)** `pnpm --filter web notice:set --target production --mode scheduled --starts <window start ISO> --minutes 60
--message "$L1" --via ssh` (dry run first with `--dry-run`; `maintenance.md`), with the approved copy
(`apps/web/scripts/launch/lib/launch-copy.ts`, kept equal to this line by `launch-copy.test.ts`):

```bash
L1='ReplayChess is moving to its new coaching app. Your account, games and membership come with you.'
```

No duration in it: the maintenance page shows the countdown and adds "Back around HH:MM UTC" itself.

Status page (`monitoring.md`), scheduled maintenance T … T+60 min with the announcement L2 (the window's date):
`Planned move to the new ReplayChess, <YYYY-MM-DD> 04:00–05:00 UTC. Sign-in, games and memberships carry over. Follow progress here.`

## 5. Rehearsals and drills (§8.9)

### 5.1 Rehearsal 0 on the real dump (T−14 d, owner laptop, local Docker Postgres 17)

The same commands as the window steps 2–11 (§7), with `PROD_DIRECT_URL` pointing at a local Docker Postgres 17 at the 17
baseline migrations (`pg-tools.ts migrate --to new --upto baseline --apply`) and the old database read once for a fresh
read-only dump. Then `backfill-all.ts` dry run and `--apply` and `verify-counts.ts` at both stages. Pass: every step green,
the expected counts, and a reviewed `launch/sql/transit-fixups.sql` if the probe found drift. Then tick `P2.rehearsal-0`.

### 5.2 The local rehearsal driver (synthetic data; what the build proved)

`apps/web/scripts/launch/rehearse-local.ts` runs the window's real commands as child processes against loopback databases
only (it refuses any other host and the protected databases), times each step and writes a counts-only report:

```bash
pnpm --filter web exec tsx scripts/launch/rehearse-local.ts steps run              # the step table (also restore-drill, rollback-drill)
pnpm --filter web launch:rehearse-local run --label <label> --work <dir outside the repo> --upstream <loopback> --posthog <loopback> \
  --age-identity <key file> --worker-start <hook> --worker-stop <hook> --socket-ready <loopback>/ready
pnpm --filter web launch:rehearse-local restore-drill --label <label> --work <dir> --identity <key file> --backup-mirror <dir> --worker-start <hook>
pnpm --filter web launch:rehearse-local rollback-drill --label <label> --work <dir of a run> --worker-start <hook> --worker-stop <hook>
```

The reports in `launch/reports/` (`rehearsal-local-1.json`, `rehearsal-local-2.json`, `restore-drill-local.json`,
`rollback-drill-local.json`) say `data: "synthetic"` and `rehearsal: "R0-local"`. Timings: §12.

### 5.3 R#1 (T−7 d) and R#2 (T−3 d) on Neon rehearsal branches

Branch `rehearsal-<n>`, a child of `production` (empty at 17); Vercel `launch` → `next.playchess.tech`; OCI prod boxes on
the rehearsal branch; `ws-next`. Window steps 2–12 and 15–16 exactly as in §7 (with `PROD_DIRECT_URL` = the rehearsal
branch), with a fresh **read-only** dump of the live database (no freeze). Then:

```bash
PROD_SMOKE_LIVE=1 PROD_SMOKE_BASE_URL=https://next.playchess.tech PROD_SMOKE_VARIANT=<variant> \
  pnpm --filter web exec playwright test -c playwright.prod.config.ts --grep @rehearsal --retries=0
# Before it: the smoke account needs one Mistake Bank card (play one bot game with a blunder on next. and let it
# analyse). "the bank session: one card graded" is reported SKIPPED (annotation `not-run`) when the bank is empty:
# a skipped row is a rehearsal step that did not happen, not a pass.
PROD_SMOKE_LIVE=1 PROD_SMOKE_BASE_URL=https://next.playchess.tech pnpm --filter web test:prod-smoke --retries=0
```

On `next.` only `/sign-in` and the SSO callback are open (plan §4 S3): its "Forgot password?" and "Start a free trial"
links, and a signed-in account that is not on `PRELAUNCH_ALLOWLIST` (sent to `/pricing`), land on the lane's 404 by
design. Reset an allow-listed account's password from the Clerk dashboard of the production instance (Users → the
account → reset), never on the lane, and sign a wrong account out from the avatar menu.

Sessions for the signed-in rows come from `save-session.ts` (manual sign-in, file outside the repo):

```bash
pnpm --filter web exec tsx scripts/launch/save-session.ts --base https://next.playchess.tech --out ~/replay-launch/smoke-state.json --mark-synthetic --apply
```

Expected on `next.` only: P1's `prod-guard` robots assertion fails there by design (robots is `Disallow: /` on the lane).
Plus the manual checklist (`docs/qa/phase-13-signoff.md`), URL parity on `next.` (§4 f), the capacity runs of
`perf/README.md` "Phase 13" (the socket ramp with `v2-manifest.ts --env production --rehearsal`, the worker throughput
with `perf/analysis/enqueue.ts --apply --rehearsal`, `boot-cold`, Lighthouse; each refuses a database that has opened and
any socket but `ws-next.`), and the deployed coach-abort test (P21). R#2 is timed (steps 2–11 ≤ 30 min) and adds the drills:

| Drill | How | Budget |
|---|---|---|
| D-web-move | move `next.playchess.tech` to the old Vercel project and back (`_vercel` TXT) | ≤ 5 min each way |
| D-dns | `dns.ts set ws-next A 44.222.7.147 --ttl 300 --apply`, `docker compose restart caddy`, back again | ≤ 5 min |
| D-vercel | Instant Rollback of `replay-chess` between two production deployments | ≤ 1 min |
| D-oci | `deploy-oci.yml` with the R#1 `image_tag` on both boxes during a live game on `next.`, then forward | ≤ 4 min each way, 0 plies lost |
| D-neon | restore `rehearsal-2` from its post-step-11 snapshot | ≤ 10 min |
| D-freeze | enable and disable the two freeze rules on the old project for 60 s (announced) | rules act ≤ 30 s |
| D-sw | the `SW_KILL_SWITCH=1` build as a `launch` Preview deployment (`rollback.md` "Service worker") | ≤ 10 min to a clean browser |
| D-notice | `notice.ts --via ssh` against the prod box via `ws-next`: `system:notice` reaches an open tab | ≤ 5 s |

Each rehearsal writes `launch/reports/rehearsal-<n>.json` (counts and timings only). A rehearsal branch holds PII:

Type before deleting it (right after the rehearsal):
`I am deleting the Neon branch rehearsal-<n> of project replay-chess, which is not production`

## 6. Go/no-go G0

T−60 min. Go only if: preflight all 27 green (P0 and P16 hard blockers); R#2 passed with every drill; the owner is free
for 4 hours; no live tournament on the old site (`node scripts/ops/oci-live-tournaments.mjs https://www.playchess.tech`
exits 0); the Clerk, Vercel, Neon, Cloudflare and payment provider status pages show no incident.

```bash
pnpm --filter web exec tsx scripts/launch/audit-note.ts --action launch.window_started --target-env PROD_DIRECT_URL --i-am-in-the-window   # dry run
```

(The row is written with `--apply` after step 10, when `audit_logs` exists on production.)

### Known issues carried into the launch (not P13 code; the owner decides at G0)

| Issue | Seen | Owner | Launch impact |
|---|---|---|---|
| Signed-in non-members on `/settings/membership` (the renewal path: R, Q in the local review) get the old site's Navbar (`features/settings/SettingsShell.tsx`, marketing chrome) instead of the v3 marketing header (re-checked on the merge onto dev: dev's fix rounds 7–9 reworded the Membership card per state, active / trial / renewal pending / period ended, in `app/components/billing/MembershipCard.tsx` and `lib/billing/copy.ts`, but left the shell and its Navbar as they were); on iPhone its icon buttons are 28–38 px | verify-1 re-run UI U3, the early rollout on the local stack | P10 / P11 (the same legacy Navbar is the marketing chrome of every `(app)` page for non-members) | Cosmetic, no broken path: the page works and Membership renews. Fix after launch, or before G0 if the owner wants the renewal page on the v3 header |
| Phase 10's profile pages (`/@u`, `/u/*`, `/p/*`) name `https://playchess.tech/@u` (the apex) as canonical, and the apex answers a 308 to `www` | the merged-tree rehearsal with `account-v3` on (P13 merge onto dev): URL parity flagged it until `url-parity.ts` accepted the apex as a canonical host (`EXTRA_CANONICAL_HOSTS`) | P10 (copy notes §4.0: the shared profile link is the apex) | None for search (the pages are `noindex`); the owner decides whether the canonical should name `www` |
| WebKit on the local stack answers some requests with a 421 CORS console line (`/pricing`, `/sign-in`) | P12 and P13 regressions | P11 / P12 (pre-existing, local only) | None known on Vercel; the manual checklist's real iPhone pass (§12.6) is the check |

## 7. The window (§8.3)

Target 60 minutes, budget 90. Planned Sunday 04:00 UTC (OD-5). `<ts>` = the window's UTC timestamp, used in every file
name.

| Step | T+ | Actor | What | Local rehearsal time (§12) |
|---|---|---|---|---|
| 1 | 0 | O | freeze the old site | — (live) |
| 2 | 2 | C | final dumps, archive | 6.0–11.3 s (+ transit 5.9–12.2 s) |
| 3 | 6 | C | target check, snapshot `prelaunch-empty` | 0.9 s |
| 4 | 8 | O / C | data-only restore | 0.7–1.0 s |
| 5 | 10 | C | verify `restored` | 1.3–3.1 s |
| 6 | 12 | O | C3/C3v confirmation | — |
| 7 | 12 | C | `migrate deploy` + status | 2.4–5.6 s |
| 8 | 15 | C | grants, check-grants | 2.9–6.5 s |
| 9 | 17 | O + C | backfills 1–15 | 74–93 s |
| 10 | 30 | C | verify `upgraded`, audit row | 3.0–3.1 s |
| 11 | 34 | C | snapshot `postlaunch-ready` | 0.6–1.1 s |
| 12 | 36 | GA / C | OCI deploy, seed-recurring | 10.2–12.0 s |
| 13 | 38 | C | `ws-chess` DNS flip | — (live) |
| 14 | 38–40 | O / C | maintenance on, domain move, Clerk webhook, catalogue purge | — (live) |
| 15 | 43 | O | admin smoke | — (live) |
| 16 | 50 | C | reconcile re-run, member gate on | 17.3–19.0 s |
| 17 | 55 | O | G2, open | — (live) |
| 18 | 56 | O | real money path | — (live) |
| 19 | 60 | O / C | status resolved, cron on, IndexNow, sitemaps, warm-cache | — (live) |
| 20 | 60–120 | C | after-opening backfills 16–19, campaign B | 13.5–21.0 s + drain |

### Step 1 · T+0 · O · Freeze the old site

Type before enabling the rules:
`I am freezing the old site: enabling the firewall rules freeze-api and freeze-pages on the old Vercel project`

Old Vercel account (Claude in Chrome) → the old project → Firewall: enable **freeze-api** (`path starts with /api/` →
Deny) and **freeze-pages** (every other non-asset path → Redirect 307 `https://status.playchess.tech`; Deny if Hobby rules
cannot redirect, Q2). Disable the old project's cron jobs, if any. Status page: "in progress". Then the PostHog
annotation every hypercare chart expects (`ops/posthog/launch-hypercare.json`):

```bash
pnpm --filter web launch:annotate --text "Launch freeze"            # dry run
pnpm --filter web launch:annotate --text "Launch freeze" --apply
```

Check: `curl -s -o /dev/null -w '%{http_code}\n' -X POST https://www.playchess.tech/api/user/sync` → 403;
`curl -sI https://www.playchess.tech/pricing` → 307 to the status page. If it fails: the hotfix fallback on the old
project (D6), +10 min.

### Step 2 · T+2 · C · Final dumps

```bash
pnpm --filter web exec tsx scripts/launch/lib/pg-tools.ts dump-full --from old --out ~/replay-launch/old-full-<ts>.dump --i-am-in-the-window
pnpm --filter web exec tsx scripts/launch/lib/pg-tools.ts list --in ~/replay-launch/old-full-<ts>.dump
age -r <owner age recipient> -o ~/replay-launch/old-full-<ts>.dump.age ~/replay-launch/old-full-<ts>.dump
pnpm --filter web exec tsx scripts/launch/lib/pg-tools.ts dump-data --from old --out ~/replay-launch/old-data-<ts>.dump --i-am-in-the-window
```

`dump-full` and `dump-data` print the byte count and sha256 (record both in the window notes). `list` must print the TOC
counts (it reads the archive without crashing on large dumps since the EPIPE fix, D-K2). Upload
`old-full-<ts>.dump.age` to R2 `replay-backups/legacy/` (Cloudflare dashboard, or `aws s3 cp` with the
`R2_BACKUP_*` credentials). Prove the archive decrypts before you rely on it:

```bash
pnpm tsx scripts/ops/age-decrypt.ts --identity ~/.age/replay-backups.key --in ~/replay-launch/old-full-<ts>.dump.age --out ~/replay-launch/check-<ts>.dump
shasum -a 256 ~/replay-launch/old-full-<ts>.dump ~/replay-launch/check-<ts>.dump && rm -P ~/replay-launch/check-<ts>.dump
```

**If the drift check (§4 b) found drift, the direct data-only dump cannot be restored** (`pg_restore` stops at the
first drifted column, e.g. `column "lastSeenAt" of relation "users" does not exist` in the local rehearsals): skip the
`dump-data --from old` line and take the transit path (§8) now; step 4 then restores `transit-data-<ts>.dump`. If it fails: retry;
abort → R0.

### Step 3 · T+6 · C · Target check and the `prelaunch-empty` snapshot

```bash
pnpm tsx scripts/db/apply-roles.ts --url-env PROD_DIRECT_URL --read launch/sql/target-check.sql --i-am-in-the-window
```

Must end in `target_ok | t` (exactly the 17 baseline migrations, every table empty). Anything else: **stop and ask**.
Then the Neon snapshot `prelaunch-empty` of `production` (Neon console → `production` → Snapshots → Create, or the API with
`NEON_API_KEY`).

### Step 4 · T+8 · O confirms, C runs · Data-only restore

Type before the restore:
`I am restoring <the data dump file> into the Neon branch production of project replay-chess, which is empty at migration 17`

```bash
pnpm --filter web exec tsx scripts/launch/lib/pg-tools.ts restore-data --to new --in ~/replay-launch/old-data-<ts>.dump --i-am-in-the-window          # dry run
pnpm --filter web exec tsx scripts/launch/lib/pg-tools.ts restore-data --to new --in ~/replay-launch/old-data-<ts>.dump --apply --i-am-in-the-window
```

The script asks `apply? (yes)`; anything but `yes` exits 1 with `declined: nothing written`. One transaction, exit on
error. If it fails: restore `prelaunch-empty`, retry once; else R0.

### Step 5 · T+10 · C · Verify `restored`

```bash
pnpm --filter web exec tsx scripts/launch/verify-counts.ts --stage restored --label window-restored-<ts> --i-am-in-the-window
```

Every check passes (counts, identity digests, catalogue content digests, openings = the TSVs (3,641), sequences, 0 FK
orphans, billing fields equal). Report `launch/reports/window-restored-<ts>.json`. If it fails: restore from the
snapshot; investigate; else R0.

### Step 6 · T+12 · O · Confirm the contract pair C3/C3v

The owner answers this question with "yes" (OD-14, CLAUDE.md rule 5):
`This command changes delete behaviour on four foreign keys of the production database. Are you sure?`

Without it the launch SHA cannot deploy (the folders are in its history) → R0.

### Step 7 · T+12 · C · `prisma migrate deploy`

Type before the migration:
`I am running prisma migrate deploy on the Neon branch production of project replay-chess; this never resets the database`

```bash
pnpm --filter web exec tsx scripts/launch/lib/pg-tools.ts migrate --to new --upto all --i-am-in-the-window              # dry run
pnpm --filter web exec tsx scripts/launch/lib/pg-tools.ts migrate --to new --upto all --apply --i-am-in-the-window
DATABASE_URL="$PROD_DIRECT_URL" DIRECT_URL="$PROD_DIRECT_URL" pnpm --filter @repo/db exec prisma migrate status
```

`migrate` runs `prisma migrate deploy` (never `migrate dev`, never `db push`). Status must say "Database schema is up to
date". The schema head is **`20261216100100_m13b_schema_head_fn`** (not `…_m13a_jobkind_backup`): 52 folders in the tree,
the 17 production already has plus the 35 of the variant's `migrations[]` (the same 35 under `full` and `early`, Phase
12's `m12_tournaments_admin`, `m12v_validate_tournament_host_fk` and `m12j_join_order_integer` included; m12j rewrites the
small `tournament_participants` table under ACCESS EXCLUSIVE, bounded by its `lock_timeout`, while the old site is frozen). If it fails: read the failing migration; a lock timeout → retry; anything else → restore
`prelaunch-empty` + R0. Never edit an applied migration; a fix is a new folder.

### Step 8 · T+15 · C · Grants

Type before the grants:
`I am applying the post-migrate role set (table and column grants, schema_head execute) to the Neon branch production of project replay-chess`

```bash
pnpm tsx scripts/db/apply-roles.ts --url-env PROD_DIRECT_URL --stage post-migrate --i-am-in-the-window            # dry run
pnpm tsx scripts/db/apply-roles.ts --url-env PROD_DIRECT_URL --stage post-migrate --apply --i-am-in-the-window
pnpm tsx scripts/db/check-grants.ts --url-env PROD_DIRECT_URL --i-am-in-the-window
```

`check-grants` (read-only): 0 missing, 0 extra, no runtime role owns anything or has CREATE. This also grants
`schema_head()` to `replay_app`, after which `/api/health?deep=1` reports `schema.head`. The set includes Phase 12's
`socket.p12.sql` (replay_realtime: the arena columns) and `replay_worker.p12.sql` (the podium milestone read) after the
P10/P11 files and before `replay_app.p13.sql` (`packages/db/sql/production/order.json`).

### Step 9 · T+17 · O + C · Backfills 1–15

Set `BACKFILL_ALLOWED_HOSTS` to the production direct host for the window.

```bash
pnpm --filter web exec tsx scripts/launch/backfill-all.ts --phase window --label window-backfills-<ts> --i-am-in-the-window      # dry run: every count
pnpm --filter web exec tsx scripts/launch/backfill-all.ts --phase window --apply --label window-backfills-<ts> \
  --lessons-reviewed-by <name> --health-url https://<production deployment>/api/health \
  --revalidate-url https://<production deployment> --i-am-in-the-window
```

Type before the `--apply` run:
`I am applying the launch backfills 1-15 to the Neon branch production of project replay-chess`

The script asks `apply? (yes)` before each step, runs the plan's verification after it and stops at the first failure;
resume with `--from <step>`. Steps (variant `full`): `system-users`, `play-columns`, `onboarding`, `trial-ledger`,
`linked-accounts` (without `--queue-imports`), `opening-epd`, `catalog-keys`, `explanations-to-r2`, `learn-content`,
`player-ratings`, `account-backfills`, `tournaments` (B7, `apps/web/scripts/backfill/tournaments.ts --dry-run` /
`--apply`: legacy tournaments get slugs and arena rows; from here the one-way rule of §2 holds; its silent
`MILESTONES_EVALUATE` jobs for frozen podiums wait in the queue until the worker starts at step 12; reported
`not-in-variant` under `early`),
`clerk-claims` (step 13: the owner answers the 20-user claims sample), `reconcile-billing` (step 14, §13; a failed read
stops the launch, no waiver: security review H1), `bank-weakness`.
`--revalidate-url` purges the catalogue tags on the deployment serving production; when the deployment's own URL answers
401 (Deployment Protection), leave it out: step 14's explicit purge on `www` covers every catalogue tag. A data fix
needs a reviewed one-off SQL file and its own typed line (`I am running <file> on the Neon branch production of project
replay-chess`); a skipped step needs the owner's written waiver in the report. A structural failure → R0.

### Step 10 · T+30 · C · Verify `upgraded`

```bash
pnpm --filter web exec tsx scripts/launch/verify-counts.ts --stage upgraded --label window-upgraded-<ts> --i-am-in-the-window
pnpm --filter web exec tsx scripts/launch/audit-note.ts --action launch.window_started --apply --i-am-in-the-window
```

A passing `upgraded` run writes the `launch.data_migrated` audit row itself. Then G1 (§9).

### Step 11 · T+34 · C · Snapshot `postlaunch-ready`

Neon snapshot `postlaunch-ready` of `production` (Launch keeps both snapshots).

### Step 12 · T+36 · GA / C · OCI deploy and the first recurring rows

`deploy-oci.yml` → `workflow_dispatch` with `environment: production`, `image_tag: <launch tag>`, `targets: socket,worker`,
`start: true`. Then:

```bash
curl -sS https://ws-next.playchess.tech/ready                    # ready: true
curl -sS -o /dev/null -w '%{http_code}\n' https://ws-next.playchess.tech/worker/ready      # 200
pnpm --filter web exec tsx scripts/launch/seed-recurring.ts --i-am-in-the-window                     # dry run: the two rows
pnpm --filter web exec tsx scripts/launch/seed-recurring.ts --apply --i-am-in-the-window             # rows + one signed kick
```

Type before `seed-recurring --apply`:
`I am inserting the first HOUSEKEEPING and BACKUP rows into the Neon branch production of project replay-chess`

Check: one future `QUEUED` row each for `BACKUP` and `HOUSEKEEPING` (the script prints them). If it fails: fix the env;
else R0 (nothing public yet).

### Step 13 · T+38 · C · Flip `ws-chess`

```bash
pnpm tsx scripts/ops/dns.ts set ws-chess A 132.226.190.10 --ttl 60                                # dry run: the diff
OPS_APPLY=1 pnpm tsx scripts/ops/dns.ts set ws-chess A 132.226.190.10 --ttl 60 --apply
ssh -i ~/.ssh/oci_deploy deploy@132.226.190.10 'cd /opt/replay-chess && docker compose restart caddy'
dig +short @1.1.1.1 ws-chess.playchess.tech && curl -sS https://ws-chess.playchess.tech/ready
```

The script asks for `apply 1 dns change to playchess.tech` (typed exactly). Check: 132.226.190.10 and `ready: true` with a
valid certificate. If it fails: restart Caddy again; DNS back to 44.222.7.147 → R0.

### Step 14 · T+38–40 · O / C · Maintenance on, domain move, Clerk webhook, catalogue purge

1. Maintenance (the notice is already `scheduled`):

   ```bash
   pnpm --filter web notice:set --target production --mode active --minutes 30 --message "$L1" --via ssh --dry-run
   pnpm --filter web notice:set --target production --mode active --minutes 30 --message "$L1" --via ssh
   ```

   Wait **120 s** (P11's `scheduled` memo).

2. Type before the domain move:
   `I am moving www.playchess.tech and playchess.tech from the old Vercel project to replay-chess`

   Vercel `replay-chess` → Domains: add `www.playchess.tech` (primary) and `playchess.tech` (308 → `www`), verify with
   the `_vercel` TXT (Vercel MCP `add_project_domain` + `verify_project_domain`, or the dashboard).
3. Clerk (production instance): create the webhook endpoint `https://www.playchess.tech/api/webhook/clerk` (events
   `user.created`, `user.updated`, `user.deleted`, `session.revoked`, `session.ended`), put its signing secret in
   `CLERK_WEBHOOK_SIGNING_SECRET` on `replay-chess` Production, delete the rehearsal endpoint on `next.`. Path N only:
   the new Clerk DNS values.
4. Catalogue purge on the deployment now serving `www` (D-K3: rehearsal and T−1 d renders must not survive):

   ```bash
   curl -sS -o /dev/null -w '%{http_code}\n' -X POST https://www.playchess.tech/api/internal/revalidate \
     -H 'content-type: application/json' -H @<(printf 'x-internal-token: %s\n' "$INTERNAL_API_SECRET") \
     --data '{"v":1,"tags":["catalog-version"]}'
   ```

   200 expected (the header comes from a file descriptor, so the secret is never on the command line).

Check: `curl -s https://www.playchess.tech/api/health` → `buildId` = the launch SHA, `env: "production"`; signed-out `/`
is the new landing; app routes answer `V3Maintenance` (503); `/openings/eco/a` answers 200. If the domain does not move
within 10 min → R1 (a no-op if it never left; unfreeze).

### Step 15 · T+43 · O · Admin smoke on production

Owner's existing account (ADMIN bypass): sign in with Google → `/home`; `/games` = the old count; open a legacy game →
analysis runs; `/admin` counts (Users ≥ 104, Games ≥ 378, Positions 3,641, Legends 51, Tournaments 18, or the real probe
numbers); `/@<username>`; `/settings/membership`; a bot game → review; a friend game owner ↔ smoke account on phone +
desktop; `/pricing` live prices; open the live checkout page (do not pay). Also:

```bash
curl -sS 'https://www.playchess.tech/api/health?deep=1'        # db.ok true, schema.head 20261216100100_m13b_schema_head_fn, engine
pnpm --filter web exec tsx scripts/launch/preflight.ts --health --socket-origin https://ws-chess.playchess.tech --i-am-in-the-window
```

And, signed in as the owner (an admin, `admin-v3` rolled out): `/admin` → the health tile (Phase 12's ADM-11
`GET /api/admin/health`: socket status, live games, analysis queue) and Recent activity, which shows the
`launch.data_migrated` row as "Production data migrated · <n> users · <n> games · <n> openings" (adapter AD-1). `/tournaments`
lists the migrated tournaments (B7) and `/t/<slug>/results` of a finished one shows its podium.

If something fails: fix forward with a Vercel deploy if ≤ 15 min, else R1.

### Step 16 · T+50 · C · Reconcile again, member gate on

```bash
pnpm --filter web exec tsx scripts/launch/backfill-all.ts --only reconcile-billing --i-am-in-the-window          # dry run: the differences
pnpm --filter web exec tsx scripts/launch/backfill-all.ts --only reconcile-billing --apply --i-am-in-the-window
```

Type before the `--apply` line:
`I am applying the billing reconcile to the Neon branch production of project replay-chess`

Pass: 0 differences and 0 failed reads after the re-read. A failed read (a stored subscription the provider cannot
account for, e.g. a row still entitled through a retired provider) is a hard stop (security review H1): `--apply`
writes nothing while one exists, and step 17 does not start until the row is fixed (cancelled at the old provider and
ended) and a re-run reads 0. Then, when the 20-user claims sample of step 9 passed, Vercel `replay-chess` Production env
`MIDDLEWARE_MEMBER_GATE=on` and a redeploy of the same build (≈ 2 min). If only the member gate cannot go on: keep it
off (the page-level checks still hold) and fix later.

**Then, still before opening: B-L3 (the PostHog alias, plan step 19) runs now** (P13-D47; verify-1 re-run CD, "PostHog
merge rule"). The old site identified people with their `googleId`, so their PostHog persons are identified; PostHog
adds a fresh distinct id to an identified person, but refuses to merge two persons when the alias's person is
identified. A returning member who consents in the first hour after opening gets a person for the new `referenceId`
of their own, and the T+60 alias would then be refused silently (the capture API still answers 200). Before step 17 no
new-app person exists for anyone but the allow-listed lane accounts, so every alias lands:

```bash
pnpm --filter web exec tsx scripts/launch/backfill-all.ts --only posthog-alias --phase after-open --i-am-in-the-window          # dry run: who is aliased (counts)
pnpm --filter web exec tsx scripts/launch/backfill-all.ts --only posthog-alias --phase after-open --apply --i-am-in-the-window  # then answer `yes`
```

Since the consent rule of 2026-12-25 (`docs/native/BACKEND-COMPLIANCE.md` C1) the alias is sent only for people whose
stored choice allows analytics. Right before opening nobody has chosen, so this run finds nobody (`users 0`) and a
returning member starts a new PostHog person. That is a decision for the owner: keep the rule, or approve one alias run
without it.

Step 20's run of 16–19 repeats it (idempotent at PostHog) and catches whoever has allowed analytics by then. Stage B check before R#1 (owner, a
PostHog test project, never production): identify a test id A, then `$create_alias` B → A succeeds; identify B first,
then the same alias is refused. If PostHog merges in both cases, the timing does not matter and this sub-step may move
back to step 20.

### Step 17 · T+55 · O · G2 and open

G2 (§9). Then:

```bash
pnpm --filter web exec tsx scripts/launch/open.ts --via ssh                                       # dry run: notice.ts --dry-run, the audit row, the annotation
pnpm --filter web exec tsx scripts/launch/open.ts --apply --via ssh --i-am-in-the-window
```

`open.ts --apply` asks before each of its three steps (type `notice`, `audit`, `annotate`): `notice:clear` (Edge Config
`resolved` + the signed `system:notice`), the `launch.opened` audit row, the PostHog annotation "Launch opened". Then:
repository variable `PROD_SMOKE_SCHEDULE=on` (enables `prod-smoke-schedule.yml`); `SELECT pg_stat_statements_reset();` as
the owner role. Stop the old socket process on the AWS box:

Type before stopping it:
`I am stopping the old socket server on 44.222.7.147; R1 starts it again`

Check: after 90 s an incognito member sees `/home`, not maintenance. If not: `notice:set` again; investigate.

### Step 18 · T+56 · O · The real money path

The owner starts the Coaching monthly **trial** with a real card on their own account → `/checkout/activating` → trial
member. The trial is then ended through the provider (§13: `PATCH /v1/subscriptions/{id}` with `trial_end` = `now`),
the first charge (US$5.00, tax included) appears in the provider's live dashboard, and its webhooks make the membership
a paid one. Between the trial end and those webhooks the Membership card says the renewal is pending (no stale date as
a renewal or access end; dev fix rounds 8–9) and a plan switch is refused with `409 conflict`, reason
`renewal_unconfirmed` ("Plan changes open again once your renewal is confirmed."): expected, not a defect; do not test a
plan switch until the charge's webhooks are processed. Then the refund, with the support script (it checks the 15-day
window and the once-per-person rule, then refunds every paid charge in full with the reason `guarantee`):

```bash
cd apps/web && pnpm exec tsx scripts/billing/refund.ts --user <the owner's referenceId>            # dry run: the decision
```

Type before the `--apply` line:
`I am refunding the test charge on my own subscription through the payment provider's live API`

```bash
cd apps/web && pnpm exec tsx scripts/billing/refund.ts --user <the owner's referenceId> --apply
```

The refund webhooks end the access (the app cancels the subscription at the provider, `billing.refund` audit row) and
record the owner's one money-back (`users.moneyBackRefundedAt`). The smoke account starts its trial with the same card and
cancels at once ("Trial ends on <date>. You won't be charged."). Check: each webhook processed in < 1 min (Sentry span, a
`webhook_events` row); the charge and the refund in the provider's live dashboard; the owner's `/settings/membership`
shows no membership. Checkout or webhooks broken > 30 min → R1 before the point of no return.

### Step 19 · T+60 · O / C · Resolved, cron, search engines, warm-up

Status page "resolved", with L3: `Done. Welcome to the new ReplayChess.` **Cron jobs re-enabled on `replay-chess`** (the next `0 4 * * *` run is tomorrow's). The old
project's firewall stays on. IndexNow `scope=all` (GitHub → Actions → `indexnow.yml` → Run workflow, `scope=all`; owner,
once CI is available again). Google Search Console: submit `sitemap.xml`, `sitemap-legends.xml`, `sitemap-openings.xml`.

```bash
LAUNCH_LIVE_READS=1 LAUNCH_ALLOWED_HOSTS=www.playchess.tech pnpm --filter web exec tsx scripts/launch/warm-cache.ts --base https://www.playchess.tech --list   # reads the sitemaps, prints the pages
LAUNCH_LIVE_READS=1 LAUNCH_ALLOWED_HOSTS=www.playchess.tech pnpm --filter web exec tsx scripts/launch/warm-cache.ts --base https://www.playchess.tech
```

### Step 20 · T+60–120 · C · After-opening backfills and campaign B

```bash
pnpm --filter web exec tsx scripts/launch/backfill-all.ts --phase after-open --label after-open-<ts> --i-am-in-the-window     # dry run
pnpm --filter web exec tsx scripts/launch/backfill-all.ts --phase after-open --apply --label after-open-<ts> --i-am-in-the-window
```

Type before the `--apply` run:
`I am applying the after-opening backfills 16-19 (milestones, legacy analysis, first imports, PostHog alias) to the Neon branch production of project replay-chess`

Steps: `milestones` (B14, silent jobs), `legacy-analysis` (`enqueue-analysis.ts --entitled-only --budget p4`: BACKLOG,
newest first, 50 for members, 20 for trialists), `first-imports` (`linked-accounts.ts --apply --queue-imports`; only
entitled users are released), `posthog-alias`. Then campaign B (members first):

```bash
pnpm --filter web exec tsx scripts/launch/announce.ts --campaign b --send --i-am-in-the-window      # typed: send <n> launch emails (campaign b)
```

Watch: job counts as predicted, the worker drains, `queue_stale` silent. If live games starve: the worker's kill switches
(`worker-down.md`, `queue-backlog.md`). Unset `BACKFILL_ALLOWED_HOSTS` afterwards.

## 8. Transit path when the old schema drifted (§8.4)

Taken only when step (b) of §4 found drift. The fix-up file is written and reviewed in rehearsal 0; the window never
improvises SQL.

```bash
docker run -d --name rc-transit -e POSTGRES_PASSWORD=<local throwaway> -p 127.0.0.1:55434:5432 postgres:17-alpine
# TRANSIT_DIRECT_URL = that local server (loopback only; pg-tools refuses any other host for transit)
pnpm --filter web exec tsx scripts/launch/lib/pg-tools.ts restore-full --to transit --in ~/replay-launch/old-full-<ts>.dump --apply --yes
pnpm --filter web exec tsx scripts/launch/lib/pg-tools.ts run-sql --to transit --file launch/sql/transit-fixups.sql --apply --yes
pnpm --filter web exec tsx scripts/launch/lib/pg-tools.ts drift --from transit                       # must exit 0
pnpm --filter web exec tsx scripts/launch/lib/pg-tools.ts dump-data --from transit --out ~/replay-launch/transit-data-<ts>.dump
```

Step 4 restores `transit-data-<ts>.dump` instead of the direct data dump (replace the file name in both step 4 lines); the original full dump stays the archive. `--yes` is accepted only
for loopback targets. Remove the container after the window (`docker rm -f rc-transit`; it holds PII).

## 9. Gates G1–G3 (§8.12)

| Gate | When | Go only if |
|---|---|---|
| G1 | after step 10 | `verify-counts` passed at both stages; every backfill verification passed or was waived by the owner in writing (in the report) |
| G2 | step 17 | step 15's smoke and `@prod-smoke` passed on desktop and one phone; no new production issue in Sentry except known ones; `/ready` and `/worker/ready` green for 10 minutes |
| G3 | point of no return | no R1 trigger fired; billing reconciled; the first backup present |

`@prod-smoke` against production (G2):

```bash
PROD_SMOKE_LIVE=1 PROD_SMOKE_BASE_URL=https://www.playchess.tech PROD_SMOKE_EXPECT_SHA=<launch SHA> \
  PROD_SMOKE_SCHEMA_HEAD=20261216100100_m13b_schema_head_fn pnpm --filter web test:prod-smoke --retries=0
```

**Point of no return (OD-11):** the first real charge on the new stack that is not the refunded test, or T+72 h, whichever
comes first. After it R1 is retired (`rollback.md` "Launch rollback ladder").

## 10. Hypercare and retirement (§8.11)

| When | Who | Check |
|---|---|---|
| T+0 … T+2 h | O + C | Sentry production issues (0 unexplained), 5xx rate, `/ready` and `/worker/ready`, `queue_stale`, webhook deliveries, Neon compute, Vercel function errors; `/admin` health tile (ADM-11 `GET /api/admin/health` as the signed-in owner: socket, live games, analysis queue; adapter AD-2), with `preflight.ts --health --socket-origin https://ws-chess.playchess.tech` as the fallback that needs no admin session (it also reads the worker's `/worker/ready`) |
| T+2 h, T+6 h, T+24 h | C | `url-parity.ts check --base https://www.playchess.tech --report launch/reports/url-parity-prod-<label>.json` (with `LAUNCH_LIVE_READS=1`); Speed Insights; the PostHog hypercare dashboard; `pg_stat_statements` top 20; OpenRouter spend against the coach breaker; `prod-smoke-schedule.yml` green; the first `BACKUP` at 21:00 UTC and its `worker-backup` check-in |
| T+24 h | O + C | Restore drill from the first backup (`restore-from-backup.md` §4) → `launch/reports/restore-drill-<date>.json`; then disable the P1 interim backup workflow `backup-live.yml` (type: `I am disabling the workflow backup-live.yml; its last dump of the old database stays in legacy/`); the CLAUDE.md recovery line goes with the OD-13 split. Production telemetry check (PostHog: no `app_env` dev/test events, none from CI, none from `is_internal`/`is_synthetic` users in the funnels) → sign-off |
| T+3 d | O | `dns.ts set ws-chess A 132.226.190.10 --ttl 300 --apply`. Point of no return passed → rotate the old Neon project's role passwords (read-only from then); stop the AWS instance (type: `I am stopping the old AWS socket instance; R1 is retired`) |
| T+7 d | O | CSP enforce decision (P13-D31): review the week's report-only reports (`monitoring.md` "CSP reports"); with no violation from the app itself, set `CSP_ENFORCE=on` in the Vercel `replay-chess` Production env and redeploy (a build-time switch), then load `/`, `/home`, a game and `/pricing` with the console open; any new violation → unset it and redeploy; Neon compute back to scale-to-zero; coach breaker values against real spend; the Cloudflare DNS token revoked or expired; flag-removal release planned |
| T+14 d | C | repository variable `PROD_SMOKE_SCHEDULE` removed; the first `ops-weekly.yml` production rows reviewed against the Stage C triggers (plan §14.4) |
| T+30 d | O | each confirmed separately, see below |

T+30 d retirement, one typed line each:

- `I am deleting the old Neon project chess_battle (old account) after its last encrypted archive` (after one last
  `pg-tools.ts dump-full --from old`, age-encrypted to `legacy/`, which expires with the `legacy/` lifecycle rule)
- `I am deleting the old Vercel project`
- `I am terminating the old AWS EC2 instance`
- `I am removing the DNS records next and ws-next`:
  `OPS_APPLY=1 pnpm tsx scripts/ops/dns.ts delete ws-next A --apply` and
  `OPS_APPLY=1 pnpm tsx scripts/ops/dns.ts delete next CNAME --apply`
- then `next.` out of Clerk's allowed origins and `ALLOWED_ORIGINS`, `WS_ALT_HOST` emptied in `WS_ENV_FILE`, the
  provider's test endpoint for `next.` deleted, the tombstones removed (a release), C1 scheduled (§11); DNSSEC and the
  registrar transfer only afterwards (plan §7.8, OD-23).

## 11. Contract steps after launch (§6.6)

Each is a separate release with the `db-contract` label, a fresh dump to R2 first, and the owner's confirmation before
`release-prod.yml`'s `db-migrate` job (GitHub `production` environment approval):

| Step | Earliest | Precondition | Content |
|---|---|---|---|
| C1 | T+30 d | B1 verified; every reader on typed columns for 30 days | drop duplicate and low-value indexes; strip `gameData.moveHistory` / `traceContext` (B10) |
| C2 | one release after `play-hub-v3` is at 100 % in production | `max("createdAt")` of `matchmaking_queue` older than 7 days | drop `matchmaking_queue`, `MatchmakingStatus` |
| C4 | P13 + 1 release | stats read `game_players`, links read `linked_accounts` | drop `user_stats`, `chess_com_profiles` |
| C5 | P13 + 1 release | B4's SHA check passed on production | drop `chess_positions.explanation`, `openings.explanation` |
| C12 | P13 + 1 release | all tournaments have slugs | `tournaments.slug SET NOT NULL`; drop `isSearching`, `searchingSince` |
| C6, C7 | later | no reader | data model §5.11 |

Type before each: `I am applying the contract migration <folder> to the Neon branch production of project replay-chess; it drops <what>`.
A contract folder must not be in the tree at the launch SHA (preflight rule 1). Every release after launch also needs the
enum gate (`check-enum-staging.ts --since <last production tag>`) and fresh journal fixtures (§4 g).

## 12. Timings from the local rehearsals

Local, synthetic data (the old database of package D2: 104 users, 378 games, 3,641 openings, 51 legends, 18 tournaments,
with drift, orphans and duplicates), Docker Postgres 17 on the build machine shared with other builds; reports in
`launch/reports/`. Production adds network round trips (~15 ms each from a US laptop) and Neon wake-ups, so the plan's
budgets (steps 2–11 ≤ 35 min in R#1, ≤ 30 min in R#2) stay the gate; R#1/R#2 on Neon give the real numbers.

| Measure | Run 1 | Run 2 | Budget |
|---|---|---|---|
| Window steps 2–11 (wall) | 141 s | 99 s | 30 min (R#2) |
| Step 2: dump-full + archive round trip | 5.8 s + 8.7 s | 2.0 s + 1.0 s | — |
| Step 2: transit restore + fix-ups + drift + dump-data | 5.6 + 1.8 + 4.8 + 1.9 s | 1.1 + 0.7 + 4.1 + 1.9 s | — |
| Step 3: target check + snapshot | 0.7 + 0.2 s | 0.6 + 0.3 s | — |
| Step 4: restore · step 5: verify | 0.7 s · 1.3 s | 1.0 s · 3.1 s | — |
| Step 7: migrate (49 folders) | 5.6 s | 2.4 s | < 1 min (plan §6.2) |
| Step 8: roles + check-grants | 4.3 + 2.2 s | 2.0 + 0.9 s | — |
| Step 9: backfills 1–15 | 92.8 s | 74.0 s | — |
| Step 10: verify upgraded · step 11 snapshot | 2.9 s · 1.1 s | 3.1 s · 0.6 s | — |
| Step 12: worker/socket ready + seed-recurring | 10.2 + 1.8 s | 9.2 + 0.9 s | — |
| Step 16: reconcile re-run (0 differences) | 19.0 s | 17.3 s | — |
| Steps 16–19 after-open backfills | 21.0 s | 13.5 s | — |
| Drain of the legacy analyses (fake engine; run 1 also 5 games on real Stockfish, 205 s) | 374 s, 278 analyses | 128 s, 140 analyses | `queue_stale` silent |
| Restore drill: manual backup · drill (decrypt, TOC, restore, verify, audit) | 5.1 s · 23.5 s | | 10 min each |
| Rollback drill R4 (corrupt → detect → restore `postlaunch-ready` → verify → grants → redeploy) | 36.7 s | | 60 min |
| Rollback drill R0 (abort, old DB untouched, empty from `prelaunch-empty`, target check, retry 4–5) | 3.0 s (+ 3.1 s D-neon) | | 2 min (R0), 10 min (D-neon) |

**Re-run on the merged tree (Phase 13 merged onto dev with Phase 12; variant `full`; 2026-12-23;
`launch/reports/*-merge*.json`).** Run 1 passed in 306.9 s (before: 272.4 s), run 2 in 511.6 s (484.5 s); window steps
2–11 58.2 s / 60.7 s (57.8 s / 58.1 s); step 7 applies 52/52 folders (49 before) in 1.3 / 1.4 s; step 9 runs 14 backfills
(B7 `tournaments` added: 18 legacy tournaments slugged in 1.7 s; 47.7 s / 49.7 s in all); the drain of the legacy analyses
took 166.7 s / 91.0 s (124.2 s / 60.7 s: Phase 12's podium MILESTONES_EVALUATE jobs and machine load); the real-engine
pass 40.2 s for 5 games; URL parity 3,720 URLs, 0 failures (the legacy profile and tournament URLs now answer one 308 /
307, see §6 and `rollback.md`); rollback drill 9.2 s (R4 restore 0.56 s); restore drill 19.1 s (manual BACKUP 2.0 s, 58
tables, drill 4.5 s, 56 tables match; the worker's first boot 5.2 s). The web of run 2 ran with `account-v3`,
`tournaments-v3` and `admin-v3` on, as the full variant's production rollout has them.

Not rehearsed locally (live systems, stage B): steps 1, 13–15, 17–18; D-web-move, D-dns, D-vercel, D-oci, D-freeze,
D-notice; k6 capacity runs; D-sw.

## 13. Provider specifics: Polar

Everything in this section is specific to the payment provider (Polar, merchant of record; `docs/runbooks/billing.md`
for day-to-day operations). A provider change replaces this section, the provider's local stand-in of the launch tools
(`apps/web/scripts/launch/lib/local-billing-polar.ts`), preflight's provider module
(`apps/web/scripts/launch/lib/preflight/payments-polar.ts`), the hosted-checkout helper of the rehearsal smoke
(`apps/web/e2e/prod/lib/provider-checkout.ts`) and the payment block of `ops/env/manifest.ts` (`PAYMENTS_PROVIDER_BLOCK`).
Every other step of this runbook calls the provider-neutral billing module and stays as it is. No launch script calls
the provider's API except through that module, preflight P6's read-only checks, and `scripts/billing/refund.ts`.

- **Env (names)**: `POLAR_ACCESS_TOKEN` (the production organization's app token: `checkouts:write`,
  `customers:write`, `subscriptions:write`, `orders:read`, `refunds:write`, `customer_sessions:write`; nothing else),
  `POLAR_SERVER=production` (the adapter refuses `sandbox` in a production app and `production` anywhere else),
  `POLAR_WEBHOOK_SECRET` (the production endpoint's secret; `POLAR_WEBHOOK_SECRET_PREVIOUS` only during a rotation),
  `POLAR_PRODUCT_ID_MONTHLY`, `POLAR_PRODUCT_ID_YEARLY`, `POLAR_PRODUCT_ID_LIFETIME`, and the neutral
  `BILLING_RETURN_ORIGIN=https://www.playchess.tech`. `POLAR_API_BASE_URL` must be absent (test builds only; check-env
  refuses it in production and the launch preview). The `launch` Preview holds the sandbox values (`POLAR_SERVER=sandbox`,
  sandbox token, products and the `next.` endpoint's secret, `BILLING_RETURN_ORIGIN=https://next.playchess.tech`): the
  adapter accepts `sandbox` only when the preview's `APP_ENV` is not `production` [V the preview's app env].
  In the launch shell (§1): the same names with the production values, `APP_ENV=production` (the window reconcile reads
  production only with it), and optionally `POLAR_PREFLIGHT_READ_TOKEN` (a separate read-only token: `products:read`,
  `webhooks:read`, `organizations:read`) for preflight P6's reads.
- **T−21 d (R8)**: the production organization has passed Polar's **account review** (business details, identity check,
  payout account; allow up to 14 days from the submission) and Polar has confirmed **in writing** that the coaching
  product is within its acceptable-use policy (P6 tick `P6.polar-account-review`). Not approved in time: the launch date
  moves, nothing else does. Ask in the same message whether step 18's own-card purchase and refund is acceptable (Polar's
  review guidance says not to run test purchases with real card details) [V Polar's answer; if not, step 18 is the
  smoke account's trial only].
- **T−10 d**: products in the production organization, exactly as the sandbox's (`SANDBOX-RUNBOOK` §3; created in the
  dashboard by hand, `scripts/billing/polar-setup.ts` refuses the production host): monthly US$5.00 every month and yearly
  US$50.00 every year, each with a 7-day trial, lifetime US$200.00 one-time; one fixed USD price each, tax behaviour
  `inclusive`. Organization: default tax behaviour `inclusive`, one active subscription per customer, proration
  `invoice`, benefit revocation grace 7 days, trial-abuse prevention on, portal plan changes and pause off. Webhook
  endpoint `https://www.playchess.tech/api/webhook/billing` (no redirect: `www`, no trailing slash), format raw, API
  version `2027-01`, the 20 events of `scripts/billing/polar-setup.ts` (`WEBHOOK_EVENTS`); its secret into
  `POLAR_WEBHOOK_SECRET` on `replay-chess` Production. Ids into the Vercel production env. A separate sandbox endpoint for
  `next.`. Preflight P6 reads all of this back (below).
- **Preflight P6** (`preflight.ts --only P6`, with `LAUNCH_LIVE_READS=1` and `api.polar.sh` in `LAUNCH_ALLOWED_HOSTS`):
  `POLAR_SERVER=production` with `APP_ENV=production`, the access token present (never printed), the three products
  (`GET /v1/products/{id}`: price, interval, trial, tax behaviour, not archived), the endpoint (`GET
  /v1/webhooks/endpoints`: the `www` URL exists once, enabled, `2027-01`, the 20 events) and the organization (`GET
  /v1/organizations/`: the settings `polar-setup.ts --org-settings` applies (`ORG_SETTINGS`): tax inclusive, one
  subscription per customer, prevent trial abuse, proration `invoice`, grace 7 days, portal plan changes and pausing
  off). These three reads need `POLAR_PREFLIGHT_READ_TOKEN`;
  without it each is a **manual** owner tick (`P6.polar-products-manual`, `P6.polar-webhook-manual`,
  `P6.polar-org-manual`: the same facts confirmed in the dashboard). Rehearsals: `--rehearsal` checks the sandbox
  (`sandbox-api.polar.sh`) and the `next.` endpoint instead. The live checkout proof (`P6.polar-live-checkout`: one
  session per product created from the launch lane, not paid) stays an owner tick.
- **Window steps 9 and 16**: `reconcile-billing` reads each stored subscription through `billingProvider()` (≤ 5 reads a
  second; needs `APP_ENV=production`, the production `POLAR_*` names and `--i-am-in-the-window`) and writes differences
  through `applySubscriptionSnapshot(…, { source: "reconcile" })`. The old site's rows name no subscription of this
  provider (the previous provider had no customers to migrate; its customer column maps to nothing): a stored
  subscription the provider does not hold is counted `ended` when the row grants nothing, and is a failed read when the
  row still claims access: exit 1, `--apply` writes nothing, and the launch stops until it is fixed (no override).
- **Production deployment env** (P6 `deployment env`): the app refuses `POLAR_SERVER=sandbox` whenever
  `BILLING_RETURN_ORIGIN` is the production site, and refuses a Vercel production deployment serving the production
  domain without `APP_ENV=production` (lib/billing/providers/polar/env.ts `polarServerProblems`); P6 applies the same
  rule to the values read back from the `replay-chess` project.
- **`--secret-out`** of `polar-setup.ts` always leaves the file at mode 600 (a fresh file renamed over an existing one).
- **Window step 18**: end the owner's trial now: `PATCH https://api.polar.sh/v1/subscriptions/<id>` with
  `{"trial_end": "now"}` (from the owner's own tooling with a token holding `subscriptions:write`, or the dashboard's
  "end trial now"); the charge appears as a paid order in the dashboard; the refund is `scripts/billing/refund.ts`
  (step 18).
- **R1**: Polar dashboard → Webhooks → the endpoint → Deliveries since T+40 → redeliver, so the old site applies them
  (the old site's own endpoint, if it still has one).
- **Deliveries refused during the freeze** are retried by Polar (exponential back-off, 10 attempts, up to 20 minutes
  apart; 10 consecutive failed events disable the endpoint: `docs/runbooks/billing.md` "Webhook endpoint disabled"); the
  two reconcile runs make a lost delivery harmless.
- **Smoke rows of this provider**: the rehearsal's member journey pays on the sandbox's hosted checkout with the test
  card (email prefilled or typed, card number, expiry and CVC in the provider's iframe, cardholder name, billing country;
  "Subscribe now" / "Start trial" / "Pay"); the public smoke checks the monthly, yearly and lifetime prices from the
  catalogue; the money path at step 18 covers a real charge and the guarantee refund.

## 14. Phase 12 touchpoints (adapters AD-1…AD-5)

Phase 12 is merged (the Phase 13 merge onto dev, 2026-12-19); the five adapters are swapped:

| Id | Done at the merge |
|---|---|
| AD-1 | the admin activity feed (`lib/admin/activity-format.ts`, ADM-2) shows the launch and backup rows with `launchActivityBody()` (the feed draws time and kind itself) |
| AD-2 | hypercare and step 15 read `/admin` → health (`GET /api/admin/health`, ADM-11) as the signed-in owner; `preflight.ts --health` stays for preflight P10 and as the no-session fallback |
| AD-3 | `launch/variant.json` = `full`; its `migrations[]` lists the three M12 folders and P13's two (35 folders after the 17 baseline; 52 in the tree); `early` lists the same folders |
| AD-4 | backfill step 12 `tournaments` runs under `full` (`apps/web/scripts/backfill/tournaments.ts --dry-run` / `--apply`); verify `upgraded` checks `tournaments` without a slug |
| AD-5 | `tournaments-v3` and `admin-v3` are in the `full` production rollout (registered by `lib/flags/registry/p12.ts`) |

The grants matrix (`packages/db/sql/grants.matrix.json`) was regenerated on a fresh local database built in the production
order with Phase 12's role files, and both local rehearsals were re-run with `full` (§12).
