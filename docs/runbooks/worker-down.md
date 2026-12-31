# Worker down runbook

Phase 13 plan §7.2, §7.7, §7.10, §10.3, §14.4. What to do when the production analysis worker (VM
`replay-chess-worker`, private IP 10.42.0.30, A1.Flex 2 OCPU / 12 GB) stops answering: how it is noticed, how to tell
which part failed, how to bring it back, and what members see meanwhile.

## How it is noticed

| Signal | Source |
|---|---|
| UptimeRobot "Coaching engine" down | `GET https://ws-chess.playchess.tech/worker/ready` (Caddy on the socket box → `10.42.0.30:3003/ready`; no DB call) |
| Sentry `analysis.worker_down` (error) | the web's daily cron task `worker-alive` (a signed `GET /internal/metrics`, kid `webwk`) failed |
| Sentry `analysis.housekeeping_missed` (warning) | the worker is up but no `HOUSEKEEPING` finished in 26 h (its planner stalled) |
| Sentry `ops.queue_stale`, `ops.scheduler_gap` | `opsFreshness` (when `OPS_FRESHNESS=on`): a job a member waits for (priority ≥ 80) queued > 10 min; no future `HOUSEKEEPING`/`BACKUP` row |
| Members | reviews stay on "Waiting for the engine"; imports do not progress; coach answers that need the engine degrade |

Nothing is lost while the worker is down: every job stays `QUEUED` in Postgres, and the worker drains the queue at boot
(reap stale rows → daily plan → drain), so no manual kick is needed after it comes back.

## 1. Which part failed (from a laptop)

```bash
curl -sS -o /dev/null -w '%{http_code}\n' https://ws-chess.playchess.tech/worker/ready
```

| Answer | Meaning | Go to |
|---|---|---|
| 200 | the worker is up and the engine answers | the queue, not the worker: `docs/runbooks/queue-backlog.md` |
| 503 | the worker answers but is not ready (engine not `readyok` yet, eval cache not open) | 3 |
| 502 / 504 | Caddy cannot reach 10.42.0.30:3003 (VM down, container down, network or firewall) | 2 |
| 404 | the socket box has no `WORKER_UPSTREAM` (Caddy's worker routes are off) | `docs/runbooks/socket-restart.md` ("`/worker/ready` 404") |
| no answer / TLS error | the socket box itself | `docs/runbooks/socket-restart.md` |

## 2. Network path (from the socket box)

```bash
ssh -i ~/.ssh/oci_deploy deploy@<OCI_HOST>
curl -sS -m 5 http://10.42.0.30:3003/ready; echo " → $?"
```

- Answers: the VCN path works; the problem is Caddy's upstream (`grep '^WORKER_UPSTREAM=' /opt/replay-chess/.env` must
  print `10.42.0.30:3003`, then `docker compose up -d caddy`).
- Times out: the VM is down, or the security list / the VM's iptables do not allow TCP 3003 from 10.42.0.0/24 (on the
  VM: `sudo iptables -C INPUT -p tcp -s 10.42.0.0/24 --dport 3003 -j ACCEPT && echo rule-present`; if missing, from the
  laptop: `ssh -i ~/.ssh/oci_deploy ubuntu@<OCI_WORKER_HOST> 'sudo ROLE=worker bash -s -- --firewall' <
  deploy/oci/setup-server.sh`). Check the instance state in the OCI console (Compute → Instances →
  `replay-chess-worker`).
- Connection refused: the VM is up but nothing listens on 3003: the container is down → 3.

## 3. On the worker VM

```bash
ssh -i ~/.ssh/oci_deploy deploy@<OCI_WORKER_HOST>
cd /opt/replay-chess
docker compose ps                                   # State, Health
docker compose logs --tail 200 analysis-worker
curl -sS http://127.0.0.1:3003/ready; echo          # host networking: the VM's own port
df -h / && free -m                                  # disk (eval cache, /tmp volume) and memory (8 GB container cap)
```

| Finding | Action |
|---|---|
| Container exited / restarting, log shows an `EnvError` (e.g. `WORKER_DATABASE_URL uses the owner role`, a forbidden test hook with `APP_ENV=production`, `ENGINE_THREADS must be 1`) | fix the secret `WORKER_ENV_FILE` (names: `deploy/oci/.env.worker.example`) and redeploy (4) |
| Engine errors (`stockfish` crash loop, `readyok` timeout) | restart the container (4); if it persists, roll back the image (5) |
| Database errors (connection refused, role, Neon suspended) | Neon status and the `replay_worker` role; the worker retries on its own |
| Out of memory (`OOMKilled` in `docker inspect`) | restart; if it repeats, lower the batch budgets (Stage C table in plan §14.4) |
| Disk full | `docker image prune -f`; the eval cache trims weekly to `EVAL_CACHE_MAX_GB` |
| Healthy here but 502 from Caddy | the network path (2) |

## 4. Restart or redeploy

- **Restart** (SIGTERM: the worker stops claiming, checkpoints the running analysis and releases it without counting
  the attempt, 30 s grace):

  ```bash
  cd /opt/replay-chess && docker compose restart analysis-worker
  ```

- **Redeploy** the same or a new image: `.github/workflows/deploy-oci.yml` with `environment: production`,
  `targets: worker`, `image_tag:` empty (this commit) or the current tag. The job waits for the container's healthcheck
  (≤ 2 min) and goes back to the previous bundle (`/opt/replay-chess/previous/`) if it never turns healthy.
- **VM unresponsive** (ssh hangs): OCI console → Instance → Reboot (soft), then Force reboot. Containers come back on
  their own (`restart: unless-stopped`).

## 5. Roll back the worker image

`deploy-oci.yml` with `environment: production`, `targets: worker`, `image_tag:` the previous good tag. An older worker
claims only the kinds and payload versions it knows (`kind::text = ANY`, `payload.v ≤ PAYLOAD_V_MAX`): newer jobs wait,
nothing crashes. On the VM without the workflow:

```bash
cd /opt/replay-chess
cp -p previous/docker-compose.yml previous/.env previous/.env.worker .
docker compose up -d --remove-orphans
```

## 6. VM lost (terminated, unrecoverable)

1. `scripts/ops/oci-create-worker.sh` (dry run), then `--live`, then `--apply`: it re-creates the 2/12/50 VM at
   10.42.0.30 only if the tenancy stays inside the Always Free allowance, and retries "Out of host capacity" every
   10 min for up to 48 h. It never resizes and never creates a second VM of that name.
2. `ssh … 'sudo ROLE=worker bash -s' < deploy/oci/setup-server.sh`; the security list rule (TCP 3003 from 10.42.0.0/24).
3. Update the GitHub environment `production` secret `OCI_WORKER_HOST` if the public IP changed; deploy `targets: worker`.
4. The eval cache starts empty (it re-seeds from `EVAL_CACHE_SEED_URL`); analyses are slower for a few days, not wrong.

## Kill switches while it is unstable (`WORKER_ENV_FILE`, then redeploy `targets: worker`)

| Switch | Effect |
|---|---|
| `REVIEW_LLM_TEXT=off` | review text from templates, no model calls (an OpenRouter outage or budget problem) |
| `IMPORT_PAUSED=on` | the I/O lane claims no import; imports wait, nothing fails |
| `BANK_EXTRACT_ENABLED=false` | the analysis skips the Mistake Bank extraction; `EXTRACT_MISTAKES` rows wait |
| `WEAKNESS_JOBS_ENABLED=false` | weakness recomputes end `skipped: "disabled"` |
| `BACKUP_ENABLED=false` | no nightly backup is planned or run (only if the backup itself is the problem; `ops.backup_stale` fires after 26 h) |

## Afterwards

- `/worker/ready` 200 and UptimeRobot green; the queue drains (watch `docs/runbooks/queue-backlog.md` §1 until the
  oldest priority ≥ 80 job is minutes old).
- If the outage lasted past 21:00 UTC: check that a `backup.completed` row was written that night (`opsFreshness`
  reports `backup_stale` otherwise) and that tomorrow's `HOUSEKEEPING` and `BACKUP` rows exist.
- Note the incident (start, cause, fix) for the weekly ops review.
