# Maintenance runbook

Phase 11 plan §4 S20, §5.3 "Maintenance", §7.3, §7.4 step 3, §7.5, D10 (WP-F). How to announce, start and end a
maintenance window, what each part of the product does during one, and how to check it.

## What a notice is

One JSON document, `SystemNoticeV1` (`packages/contracts/src/http/system.ts`):

```json
{
  "v": 1,
  "id": "2026-11-20-db-move",
  "mode": "scheduled",
  "startsAt": "2026-11-20T14:00:00Z",
  "endsAt": "2026-11-20T14:30:00Z",
  "message": "We’re moving games to faster servers.",
  "affects": ["all"],
  "statusUrl": "https://status.example.com"
}
```

- `mode`: `scheduled` (a banner in the app from 24 h before `startsAt`), `active` (the window is on), `resolved` (over;
  open tabs show "We’re back" for 10 minutes after `endsAt`, then the notice reads as none).
- `affects`: `all` (the whole member app), or areas: `online` (new pairings: queue, challenges, tournaments),
  `coach`, `import`. An area notice keeps every page up; only that area's APIs answer `503 maintenance` and, for
  `online`, the socket refuses new pairings.
- `statusUrl` (optional): the "Status page" link; without it the page falls back to `NEXT_PUBLIC_STATUS_URL`, and
  without either the link is hidden.

## Where it lives and who reads it

| Reader | Source | Delay |
|---|---|---|
| Web (middleware page gate, API gate, `GET /api/system/notice`) | Edge Config store `replay-ops`, key `notice`, through `getOps()` (`apps/web/lib/system/ops.ts`) | memo per instance: 300 s with no notice, 120 s while `scheduled`, 60 s while `active` |
| Web fallback (no Edge Config, or `MAINTENANCE_SOURCE=env`) | `MAINTENANCE_MODE=active\|scheduled`, `MAINTENANCE_STARTS_AT`, `MAINTENANCE_ENDS_AT`, `MAINTENANCE_AFFECTS` | a redeploy |
| Open `(app)` tabs | the socket's `system:notice` (instant), `GET /api/system/notice` on load, on refocus after 5 min, on every socket reconnect | instant / CDN 30 s |
| Socket server (pairing refusals) | the ops broadcast `{ v: 1, type: "notice", notice }`; at boot `GET <WEB_APP_URL>/api/system/notice` | instant |

P4's older switch still works next to it: `MAINTENANCE_AFFECTS=import|online|coach` (+ `MAINTENANCE_RETRY_AT`) takes
an area's APIs down without a notice (no banner, no page), **only while `MAINTENANCE_MODE` is unset**. With
`MAINTENANCE_MODE=scheduled|active` the same `MAINTENANCE_AFFECTS` names the env notice's areas and only the notice
gate reads it: a `scheduled` window takes nothing down before it starts, and an `active` one answers with the notice
(`Retry-After` to `endsAt`, `details.notice`, admin bypass).

## What happens during an `active` window

- **Pages** (`affects` includes `all`): every document request to an `(app)` route, onboarding, checkout, analysis or
  admin is rewritten to `/maintenance` (URL unchanged, `503`, `Retry-After`, `Cache-Control: no-store`,
  `x-rc-maintenance: 1`, `X-Robots-Tag: noindex`). Admins (`md.role = ADMIN` in the session claims) pass. Landing,
  pricing, marketing, legal, auth, `/offline` and `/maintenance` stay up. In-app (soft) navigations are not rewritten:
  the open tab shows the banner and swaps on the next full load.
- **APIs**: routes in an affected area answer `503 { error: { code: "maintenance", details: { retryAt, notice } } }`
  with `Retry-After: max(60, seconds to endsAt)`; with `all`, every route except webhooks, cron, internal routes,
  health, the notice itself, consent, contact, feedback, return targets and search. Admins pass. The client puts the
  notice into its cache (no toast) and shows the banner.
- **Socket** (`all` or `online`): a new pairing acks `{ ok: false, code: "maintenance", retryAfterMs }` (the legacy
  tournament lobby today; P9 queue/challenge and P12 find-match call `maintenanceGuard()`). Running games, reconnects
  and moves are never refused. The legacy HTTP pairing routes (matchmaking, tournament join/find-match, friend
  challenge create/join) answer `503 maintenance`.
- **Service worker** (PWA v3): a `503` with `x-rc-maintenance` counts as a failure, so a member's cached page is served
  instead and the maintenance HTML is never stored.
- **The `/maintenance` page**: countdown to `endsAt`, the elapsed bar, "Back around 14:00 UTC (19:30 your time)", what
  still works on this device (from the device's own snapshots), the status link. After `endsAt` it checks every 15 s
  (visible tabs only); once resolved it offers Reload (and reloads by itself in a hidden tab).

## Before you start

On the owner laptop (never in the repository): `VERCEL_API_TOKEN` (a token that can write the store),
`EDGE_CONFIG_ID` (the `replay-ops` store id), `VERCEL_TEAM_ID` if the store belongs to a team, and either a working
`gh` login (default path) or `OCI_DEV_HOST` / `OCI_HOST` plus `~/.ssh/oci_deploy` (emergency path). Check the plan
first with `--dry-run` (no network, no process).

## Announce, start, end

```bash
cd apps/web

# 1. Announce (banner in the app from 24 h before the start):
pnpm notice:set --target dev --mode scheduled --starts 2026-11-20T14:00:00Z --minutes 30 \
  --message "We’re moving games to faster servers." --id 2026-11-20-db-move --dry-run
pnpm notice:set --target dev --mode scheduled --starts 2026-11-20T14:00:00Z --minutes 30 \
  --message "We’re moving games to faster servers." --id 2026-11-20-db-move

# 2. Start (same id; --starts omitted = now):
pnpm notice:set --target dev --mode active --ends 2026-11-20T14:30:00Z \
  --message "We’re moving games to faster servers." --id 2026-11-20-db-move
#    Area-only window: add --affects online (or coach, import; comma-separated).

# 3. Optional: a restart notice to live games before restarting the socket server by hand:
pnpm notice:restart --target dev --in 60

# 4. End (open tabs show "We’re back" for 10 minutes):
pnpm notice:clear --target dev
#    Or delete the notice at once:
pnpm notice:clear --target dev --remove
```

Each `set` / `clear` (a) validates the notice, (b) writes Edge Config (1 of the Hobby plan's 100 writes a month; a
window costs about 3), (c) broadcasts it to the socket server: `--via gh` (default) runs
`.github/workflows/ops-broadcast.yml` (`workflow_dispatch`, Blacksmith runner), which pipes the notice into
`docker compose exec -T websocket node dist/cli/internal.js notice --stdin` on the server; `--via ssh` does the same
directly. The CLI signs with the container's own `ops` key, so no internal secret is handled anywhere else.
`--skip-edge` broadcasts only (a deployment on the env fallback); `--skip-broadcast` writes Edge Config only.

By hand (Actions tab → "Ops broadcast" → target, kind `notice`, the JSON, or `null` to clear) or on the server:

```bash
ssh -i ~/.ssh/oci_deploy deploy@$OCI_DEV_HOST \
  'cd /opt/replay-chess && docker compose exec -T websocket node dist/cli/internal.js notice --stdin' < notice.json
ssh -i ~/.ssh/oci_deploy deploy@$OCI_DEV_HOST \
  'cd /opt/replay-chess && docker compose exec -T websocket node dist/cli/internal.js notice --clear'
```

Without Edge Config (or with `MAINTENANCE_SOURCE=env`): set `MAINTENANCE_MODE=active` (and optionally
`MAINTENANCE_ENDS_AT`, `MAINTENANCE_AFFECTS`) in the Vercel project, redeploy, then broadcast with `--skip-edge`.
Remove the variables and redeploy to end it.

## Check it worked

```bash
curl -s https://<site>/api/system/notice                    # { "data": { "notice": { … "mode": "active" … } } }
curl -sI https://<site>/home | grep -iE 'HTTP/|retry-after|x-rc-maintenance'   # 503, Retry-After, x-rc-maintenance: 1
curl -sI https://<site>/pricing | head -1                   # 200 (marketing stays up)
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<site>/api/webhook/billing   # 401 (or 503 not configured), never 503 maintenance
```

Socket: `docker compose logs websocket | grep "maintenance notice broadcast"` shows the id, mode and socket count;
after a socket restart, `notice restored` shows the notice it read at boot.

## Edge Config reads (Hobby: 100k reads a month)

Each instance reads the store once per memo window (≈ 288 reads a day per warm instance with no notice). The weekly
ops report should carry the month's read count; at 60 % of the pro-rata quota set `MAINTENANCE_SOURCE=env` (the web
then reads only the env fallback) until the month rolls over.

## Rollback

A notice that went out by mistake: `pnpm notice:clear --target <env> --remove`. Pages and APIs recover within one memo
window (≤ 60 s while active); the socket at once. If Edge Config itself misbehaves, set `MAINTENANCE_SOURCE=env` and
redeploy: the web stops reading it.
