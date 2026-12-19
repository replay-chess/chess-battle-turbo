# deploy/oci

The WebSocket server (and, on the dev box, the analysis worker) on the two OCI Always Free A1 instances, behind Caddy.
`.github/workflows/deploy-oci.yml` builds the images and restarts the stack; this directory holds what it copies to
`/opt/replay-chess` on the server.

| File | What it is |
|---|---|
| `docker-compose.yml` | the stack: `websocket`, `caddy`, and (compose profile `worker`, dev box only) `analysis-worker` |
| `Caddyfile` | TLS, body caps, the unsigned-request pre-check on `/internal/*` and `/engine/*`, the internal route allow-list |
| `check-caddy-routes.sh` | runs Caddy from that file in Docker for the three box profiles and checks every internal route (needs docker) |
| `setup-server.sh` | one-time server preparation (the `deploy` user, Docker, the firewall) |

The socket server's `.env` comes from the GitHub secret `WS_ENV_FILE` (production) or `WS_DEV_ENV_FILE` (dev); every
name is documented in `apps/web-socket/.env.example`. Values are never committed.

## Tournament arena engine (Phase 12)

Phase-12 plan §7.5, §7.10, §14.3 and interface check D-E. These names go into `WS_DEV_ENV_FILE` / `WS_ENV_FILE`:

| Name | Default | Meaning |
|---|---|---|
| `TOURNAMENT_ENGINE` | `off` | `on` boots the arena runtime, scheduler and pairer. `off`: `POST /internal/tournaments/schedule` answers 202 `{ armed: 0 }` and the `tournament:*` socket commands ack `not_found`. Turn it on together with the web's `tournaments-v3` flag, after the M12 migrations and `socket.p12.sql` grants are applied |
| `TOURNAMENT_PAIR_TICK_MS` | `1000` | pairing tick per arena with at least two searchers (100 to 60000) |
| `TOURNAMENT_PAIR_BATCH` | `8` | most pairs per pairing call to the web (1 to 8) |
| `TOURNAMENT_RESYNC_MS` | `3600000` | re-sync of the schedule from the web (served from its Data Cache) |
| `TOURNAMENT_POOL_GRACE_MS` | `10000` | how long a search survives after the searcher's last socket closed |

With `TOURNAMENT_ENGINE=on` the server also needs `WEB_APP_URL` (it refuses to boot on dev or production without it:
the scheduler and the pairer call the web's `/api/internal/tournaments/*`, signed with the socket's kid `ws`). The
web's `INTERNAL_API_SECRET` ring must hold the socket's `ws` key, and the socket's ring the web's `web` key.

### Edge routes

- `POST /internal/tournaments/schedule` (WS-7, the web's schedule push, kid `web`) reaches the socket; other methods
  answer 405 at the edge.
- `GET /internal/metrics` signed with kid `web` (the admin console's health tile) reaches the socket. The same path
  with the worker's kids keeps going to the worker on the dev box.
- Both sit behind the unsigned pre-check (no `X-Rc-Sig` header → 401 before Node) and the 64 KB body cap.

### Redeploys during a live arena

An arena's search pools live in the socket's memory, so the deploy workflow does not restart the socket while an arena
is live: it checks `node dist/cli/internal.js arenas` (exit 3 while one is live) every 2 minutes for up to 30 minutes,
then fails the deploy. A manual run with the `force` input restarts at once (searchers lose their place and search
again; running games are restored from the journal as on any restart). The socket's own
`POST /internal/drain` answers 409 `{ activeTournaments }` in the same case unless the body has `force: true`
(`internal.js drain --force`).

Rollback: never roll the socket image back while an arena is live. Roll forward, or cancel the arena from the admin
console first (phase-12 plan §14.3).
