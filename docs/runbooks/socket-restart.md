# Socket restart runbook

Phase 13 plan §7.2, §7.7, §7.11, §8.9 (drill D-oci), §8.10. How the production socket box (`replay-chess`,
`ws-chess.playchess.tech`) restarts, deploys and rolls back, how to check it, and what to do when it does not come
back. The dev box (`replay-chess-dev`) works the same way; differences are marked **dev**.

## What a restart does (P2's drain)

1. **Notice.** The signing CLI inside the container (`node dist/cli/internal.js broadcast --in <N>`, signed with the
   container's own `ops` key; no key ever on a command line) sends `server:restarting { restartAt, resumes: true }`
   to every live game. `N` = `DRAIN_NOTICE_SECONDS` from the box's `.env`: 120 on production, 30 on dev.
2. **SIGTERM** (`docker compose up -d` with a new image, `restart` or `stop`): the server freezes every clock, fsyncs
   the game journal (volume `ws_journal`) and flushes every game to the database within 20 s
   (`stop_grace_period: 30s`).
3. **Boot.** The new process restores the games from the journal (falling back to the database) and only then answers
   `/ready` 200. Clients reconnect on their own and resume.

`GET /ready` → `{ ready, draining, restored, outboxOldestMs, dbOkAt }`: 503 while draining, before the restore finished,
or with an outbox older than 60 s. It makes no database call while idle (it would wake Neon).

## Box layout (`/opt/replay-chess`)

| File | From |
|---|---|
| `docker-compose.yml`, `Caddyfile` | `deploy/oci/` at the deployed commit |
| `.env` | the GitHub secret `WS_ENV_FILE` (names: `deploy/oci/.env.socket.example`) + `WS_IMAGE`, `WS_HOST`, `WORKER_UPSTREAM` written by the deploy |
| `.env.worker` | empty on production (the worker is its own VM); **dev**: the secret `WORKER_DEV_ENV_FILE` |
| `previous/` | the bundle the last production deploy replaced (its `.env` holds the previous `WS_IMAGE` tag) |

Containers: `websocket` (published on `WS_PRIVATE_BIND:3002`, the box's private IP, so the worker VM can reach
`/internal/emit` and `/internal/load` over the VCN), `caddy` (80/443, TLS, the edge rules of `deploy/oci/Caddyfile`).
**dev** adds `analysis-worker` (compose profile `worker`) and publishes 3002 on 127.0.0.1 only.

## Planned restart or deploy (the normal way)

Run `.github/workflows/deploy-oci.yml` (Actions → "Deploy WebSocket to OCI" → Run workflow, from `main`), or let
`release-prod.yml` call it:

| Input | Value |
|---|---|
| `environment` | `production` (needs the owner's approval of the `production` environment) |
| `image_tag` | empty = build and deploy this commit; a tag = deploy that image (a restart with the same image, or a rollback) |
| `targets` | `socket` (this box only), `worker`, or `socket,worker` |
| `start` | `true`; `false` copies the bundle, pulls and creates the containers stopped (launch mode; refused while they run) |
| `force` | `false`; `true` restarts even while a tournament is live (the job checks `scripts/ops/oci-live-tournaments.mjs` first and refuses otherwise, also when it cannot tell) |

The job: pull (the old container keeps serving; a missing tag stops here with nothing touched) → notice and wait `N` →
`up -d` → poll `/ready` for 2 minutes → on failure it restores `previous/` (config and image tag), starts it again and
fails the run. **dev**: a push to `dev` deploys the dev box with the same drain; there is no `previous/` there.

## Checks after any restart

```bash
curl -fsS https://ws-chess.playchess.tech/ready          # 200 { "ready": true, "restored": true, ... }
curl -fsS https://ws-chess.playchess.tech/worker/ready   # 200: Caddy still reaches the worker VM
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://ws-chess.playchess.tech/internal/emit   # 401 (unsigned, refused at the edge)
```

On the box (`ssh -i ~/.ssh/oci_deploy deploy@<OCI_HOST>`, `cd /opt/replay-chess`):

```bash
docker compose ps
docker compose logs --tail 100 websocket
docker compose exec -T websocket node dist/cli/internal.js metrics    # sockets, games by phase, outbox, loop lag, rss
```

The UptimeRobot monitors "Game server" (`/ready`) and "Coaching engine" (`/worker/ready`) turn green within one interval (5 min).

## Manual restart on the box (when the workflow cannot run)

```bash
cd /opt/replay-chess
N="$(sed -n 's/^DRAIN_NOTICE_SECONDS=//p' .env | tail -n 1)"
docker compose exec -T websocket node dist/cli/internal.js broadcast --in "${N:-120}" && sleep "${N:-120}"
docker compose restart websocket
for i in $(seq 1 60); do docker compose exec -T websocket wget -qO- http://127.0.0.1:3002/ready && break; sleep 2; done
```

Caddy alone (certificate trouble, after a DNS change such as drill D-dns, or a Caddyfile edit):

```bash
docker compose exec caddy caddy reload --config /etc/caddy/Caddyfile   # no dropped connections
docker compose restart caddy                                            # if reload is not enough
```

**dev, manual deploys while CI is paused:** the dev box's `.env` must hold `WORKER_UPSTREAM=analysis-worker:3003`
(written by the workflow since P13; before P13 the Caddyfile keyed on `COMPOSE_PROFILES`). Without it Caddy answers
404 for every worker route on dev: add the line, then `docker compose up -d caddy`.

## Rollback

- **By workflow (preferred):** run `deploy-oci.yml` with `environment: production`, `targets: socket`, `image_tag:`
  the previous tag (the image of the last good release). The journal is version-tolerant both ways (P2 §7.6): an older
  reader skips a newer journal and restores from the database; drill D-oci proves it (≤ 4 min each way, 0 plies lost).
- **On the box,** back to the bundle the last deploy replaced:

  ```bash
  cd /opt/replay-chess
  cp -p previous/docker-compose.yml previous/Caddyfile previous/.env previous/.env.worker .
  docker compose up -d --remove-orphans
  ```

## When it does not come back

| Symptom | Likely cause | Action |
|---|---|---|
| `/ready` 503 with `draining: true` for minutes | the old process is still draining (a long DB flush) | wait for `stop_grace_period`; then `docker compose logs websocket` |
| `/ready` 503 with `restored: false` | the boot restore is waiting on the database | check `dbOkAt`, Neon status; the server retries |
| `/ready` 503, `outboxOldestMs` > 60000 | DB writes failing (Neon, role `replay_realtime`, `DATABASE_URL`) | logs; Neon dashboard; a wrong `DATABASE_URL` needs a new `WS_ENV_FILE` and a redeploy |
| container restarting in a loop | boot refused: missing or bad env (`APP_ENV`, key rings, `ALLOWED_ORIGINS`) | `docker compose logs --tail 50 websocket` names the variable; fix `WS_ENV_FILE`, redeploy |
| Caddy 502 on every path | `websocket` down | `docker compose ps`; `docker compose up -d websocket` |
| TLS error | certificate not issued (DNS not pointing here, or a Cloudflare proxy turned on) | DNS only, never proxied; `docker compose logs caddy`; `docker compose restart caddy` |
| worker emits fail (reviews never finish live, "Waiting for the engine") while `/worker/ready` is 200 | the worker VM cannot reach `WS_PRIVATE_BIND:3002` | `.env` has `WS_PRIVATE_BIND` = this box's private IP; the security list allows TCP 3002 from 10.42.0.0/24; `sudo iptables -L DOCKER-USER -n` shows only the drop for non-VCN sources |
| `/worker/ready` 404 | `WORKER_UPSTREAM` missing or empty in `.env` | the deploy writes it; on the box add `WORKER_UPSTREAM=10.42.0.30:3003` and `docker compose up -d caddy` |
| `/worker/ready` 502 | Caddy reaches no worker at 10.42.0.30:3003 | `docs/runbooks/worker-down.md` |

## Never

- Never `docker compose down -v` on this box: `-v` deletes the `ws_journal` volume (live games lose their journal and
  restore from the database only) and `caddy_data` (every certificate is issued again, which Let's Encrypt rate-limits).
  If a volume truly has to go (a corrupt journal after a failed restore), the owner types this line first, then runs
  `docker compose stop websocket && docker volume rm replay-chess_ws_journal && docker compose up -d websocket`:

  > **Confirmation line (type it before running):** `I confirm deleting the socket journal volume on the production socket box; live games restore from the database only`

- Never run the deploy with production values from a laptop, and never put an internal key on a command line: the CLI
  inside the container signs with its own `ops` key.
