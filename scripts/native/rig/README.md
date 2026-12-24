# The native test rig

Test the iOS and Android apps against the real dev backend: a second player on demand, test data, tokens and picture comparison.

```bash
alias rig=/Users/rohitpandit/open_source/cbt-wt/native/scripts/native/rig/rig
rig help
```

Use that one path from every worktree. Nothing to install: it borrows `tsx`, `chess.js` and `sharp` from the base worktree.

Targets, fixed in `src/env.ts`: the dev site, the dev socket server and the Neon `dev` branch. The rig signs in E2E users only, with the keys in the main checkout's `apps/web/.env.test`. It reads that file into memory and never prints it. There is no production switch.

**Local backend.** The new endpoints for the apps are not on the deployed dev site yet. Add `--local` to any command to use the build of this branch on `http://localhost:3100` (`scripts/native/dev-server.sh start`; see `docs/native/BACKEND.md`): `rig --local api D GET /api/play/hub`. Database, users, sign-in and socket server are the same. `rig --local smoke` calls every new endpoint and the most used old ones and checks each answer against its contract; run it after a rebuild. It uses O, clears O's bio, and P as the admin's target.

## Before you blame the app

```bash
rig live-check O P
```

Two scripted players play one full game: challenge link, moves, checkmate, saved result. `PASS` in about 20 seconds means the web app, database, socket server and sign-in are healthy. `FAIL` names the step that broke.

## Who uses which user

| User | Tonight | User | Tonight |
|---|---|---|---|
| A | shell | I to P | spare members, for opponents |
| B | account | Q | non-member, trial already used. Read only |
| C | home and train | R | non-member, never had a trial. Read only |
| D | play | S | persona user: becomes any billing or onboarding state |
| E | game | | |
| F | review | | |
| G | learn | | |
| H | profile | | |

`rig users` shows the live state: membership, onboarding, cards due, who is busy, and which flags are off.

A user can be in **one live game at a time**, and iOS and Android of one team share a letter. So give the second platform a spare, and use these pairs:

| Team | App signs in as | Opponent |
|---|---|---|
| Play, iOS | D | I |
| Play, Android | M | J |
| Game, iOS | E | K |
| Game, Android | N | L |
| Anyone: `live-check` | | O P |

### Do not step on another team

- Sign in with your own letter only. Opponents come from your pair.
- The rig locks a letter while it plays, seeds or resets. A second command on it stops with "busy" and exit code 75. The lock covers rig commands only: **it cannot see a phone that is signed in.**
- Prefer `--mode friend` and `--mode accept`. A link can only reach the app you give it to.
- `--mode queue` is open to everybody on dev: a player waiting there gets whoever comes first. The rig keeps one opponent per pool (bullet, blitz, rapid). Play uses rapid (`10+0`), game uses blitz (`3+0`). Two players who just met are held apart for up to 60 seconds, so a second search in a row takes longer.
- Never change the state of Q or R through an app: no trial, no checkout. Use S for that.
- S is one user for all teams. Ask before you change its persona; a reset deletes its data.
- Another session on this Mac may run the web e2e suite with the same users. The rig then prints `WARNING: the web e2e suite is running`. Repeat a failed check when it is over.

## Sign the app in

```bash
rig token D            # session token, alone on stdout, valid 60 seconds
rig ticket D           # single-use Clerk sign-in ticket, valid 10 minutes, for a debug build's ticket sign-in
```

Pipe them. Do not paste them in files, logs or reports.

## Call the API as the app does

Bearer token only, no cookies, no Origin.

```bash
rig api D GET /api/me
rig api D PATCH /api/me/preferences '{"patch":{"board":{"theme":"sage"}},"baseVersion":0}'
rig api D POST /api/games '{"mode":"BOT","start":{"kind":"initial"},"color":"w","botElo":800,"tc":null}' --idem
rig api - GET /api/health                 # signed out
rig api D GET /api/me 2>/dev/null | jq .data.flags
```

The status line goes to stderr and the body to stdout. `--idem` adds a fresh `Idempotency-Key`, `-H 'name: value'` adds a header, `-` as the body reads stdin, `--raw` prints the body as it came. A stream (`POST /api/coach/messages`) prints as it arrives. The exit code is 1 for a status of 400 or more.

## Play a live game alone

```bash
# The rig makes a link, the app opens it
rig opponent I --mode friend --time 3+0
#   CODE=2BY3F5F8
#   URL=https://…/join/2BY3F5F8
xcrun simctl openurl booted "https://…/join/2BY3F5F8"

# The app makes the link, the rig accepts it (code or full URL)
rig opponent I --mode accept --code 2BY3F5F8
rig opponent I --mode accept --code "$(xcrun simctl pbpaste booted)"     # after Copy link in the app

# Matchmaking: start the rig, then search in the app with the same time control. These games are RATED
rig opponent I --mode queue --time 10+0

# Arena: see "seed --tournament"
rig opponent P --mode arena --slug rig-arena-d-19-34-ver
```

It prints `GAME=<ref>` when a game starts and `RESULT=<method> rig|app|none` when it ends, then stays 60 seconds for a rematch (`--linger 0` leaves at once).

| `--style` | What it does |
|---|---|
| `normal` | legal, simple, sensible moves at a human pace |
| `slow` | long thinks: clocks, low time, premoves |
| `resign` | resigns after `--at` moves (4) |
| `offer-draw` | offers a draw after `--at` moves |
| `disconnect` | drops the socket after `--at` moves for `--away` seconds (12), then returns. `--away 0`: never returns, the server ends the game after 30 s |
| `abort` | aborts before its first move. It must have the first move: use `--color white` |
| `rematch` | offers a rematch after each game, up to `--games` (3). Friend and queue games only |
| `mate-fast` | tries a quick mate; plays on if you defend |

| Option | Default | |
|---|---|---|
| `--time` | `3+0` | `1+0 2+1 3+0 3+2 5+0 5+3 10+0 15+10 30+0` |
| `--color` | `random` | the **rig's** colour |
| `--rated` | off | friend links only; queue games are always rated |
| `--position <slug>` | start position | friend: a legend position with its 30 s study phase, such as `kasparov-topalov-1999`; all slugs: `rig api - GET '/api/positions?collection=legend-practice'`. Queue: `--position legend` |
| `--think <ms>` | by style | fixed time per move |
| `--on-draw`, `--on-rematch` | `accept` | `accept`, `decline` or `ignore` your offers |
| `--wait <s>` | 600 | how long to wait for you |
| `--max-min <n>` | 25 | hard time limit for the whole run |
| `--trace` | off | print the socket events, tokens removed |

Ctrl-C, the time limit and errors all clean up: the link or search is withdrawn, a running game is aborted or resigned, the socket closes and the session is revoked. After `kill -9` run `rig reset <letter>`.

## Put a user back

```bash
rig reset D                             # A to P: member for a year, onboarded, no running game, no open link, default settings
rig reset R                             # Q and R, both: their registered non-member state
rig reset S --persona payment_banner    # S: an exact state. This deletes S's data first
cd /Users/rohitpandit/open_source/cbt-wt/native/apps/web && npx tsx scripts/dev/personas.ts --list
```

- Games, bank cards and ratings of A to P stay. The repo's tools refuse to delete them for shared users, and so does the rig.
- It does not sign the app out.
- It refuses unless both database URLs point at the known Neon dev branch host, and it stops with code 75 while a web e2e run holds the dev database lock.

## Make data

```bash
rig seed C --home               # 3 finished bot games, one reviewed: the "continue" card and the week count
rig seed C --train              # 2 lost games, reviewed: new cards in the mistake bank
rig seed F --review             # 1 reviewed game with its /review link
rig seed F --review --archive   # and the 40-game archive: legend comparisons, shares, an unanalysed game
rig seed D --tournament         # public 3+2 arena, 30 min, starts in 3 minutes
```

The games are real CC0 Lichess games sent through the public API, so every screen gets real clocks, openings and mistakes. A review needs the dev worker and took 15 to 80 seconds; the command says so when the worker does not answer. Data only grows. The server allows 20 new games in 10 minutes for each user.

`--tournament` joins your user and P (the only E2E admin, the host) and prints the commands to play it and to end it. End your arena when you are done; dev has one list for everybody.

## Compare pictures

```bash
REF=~/.config/replay-chess/build/native/ref
xcrun simctl io booted screenshot /tmp/bank.png
rig shots compare /tmp/bank.png $REF/boards/iphone/V3iPhoneBank__caughtup.png --out /tmp/bank-cmp.png
rig shots zoom /tmp/bank.png 40 120 160 100 --scale 6     # x y w h in pixels of the image
rig shots sheet ~/shots/ios-train --columns 5             # sheet.png in that folder
```

`compare` puts shot, reference and difference side by side at one width: red differs, orange is where one picture ends. The percentage is for spotting a change between two shots of the same state. A phone and a board never match exactly, so look at the picture. Without `--out` the file goes next to the input.

## Server limits, for each user

| | Limit |
|---|---|
| Challenge links | 10 a minute, 50 a day |
| New bot games | 20 in 10 minutes |
| Queue joins | one every 2 seconds |
| Aborts or no-shows | 3 in 10 minutes, then a 5-minute wait |
| Rated games between the same two players | 3 a day count, the rest are casual |
| Coach questions | 5 a minute, 30 a day. They cost real money: ask few |

## Dev today (2026-12-24, build 4dda7c17)

- Flag `account-v3` is off: delete account, export, username, pause and payment method answer 404.
- Flag `launch-edge` is off.
- New native routes are not on dev before a deploy. `rig api D GET /api/play/hub` answers with an HTML 404, and the rig says so. Use `rig --local`: it has them, and both flags are on there.

## Exit codes

0 fine, 1 failed, 2 wrong usage, 3 nobody turned up, 4 time limit, 75 busy, 130 Ctrl-C.
