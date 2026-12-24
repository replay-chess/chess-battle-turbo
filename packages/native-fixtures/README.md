# @repo/native-fixtures

The JSON answers that the ReplayChess iOS and Android apps use in **fixture mode** (`docs/native/ARCHITECTURE.md` §2.3): development without a server, UI tests, snapshot tests and store screenshots. Debug builds only.

- iOS: `-RCFixtures <scenario>` · Android: intent extra `rc_fixtures=<scenario>`
- The clock is frozen at **2026-12-24T18:30:00Z** (Thursday, 18:30 in `Europe/London`, the member's time zone). Every date and every label ("Today", "Dec 23", "tomorrow at 08:00") is right for that moment.
- The member is **knightowl_88**. Every other player is invented. No e-mail address outside `example.com`.
- Every body parses with the server's own zod schemas (`@repo/contracts`), and every position, move line and review is real chess. `test/` checks it.

Copy the folder `scenarios/` into the debug bundle (iOS: folder reference; Android: `assets/fixtures/`). Nothing else in this package is needed at run time.

## 1. Layout

```
scenarios/
  index.json                     all scenarios (name, extends, title) and their short names
  <scenario>/
    index.json                   which file answers which request (section 2)
    GET_api_me.json              one answer
    GET_api_games_{ref}.json     the answer for any value of {ref}
    GET_api_me_games__result=win.json    an answer for one query
    sse/<name>.json              a coach stream (section 5)
    socket/<name>.json           a socket script (section 6)
```

File name: `<METHOD>_<path without the first slash, "/" written as "_">.json`. A parameter is written with its real value or as `{name}`. A query variant adds `__name=value`. **Do not parse file names**; `index.json` says what a file is for.

One answer:

```json
{ "status": 200, "headers": { "x-example": "only when it matters" }, "body": { "data": {}, "meta": {} } }
```

| Field | Meaning |
|---|---|
| `status` | HTTP status |
| `headers` | optional. Default when absent: `content-type: application/json` |
| `body` | the JSON body. A **string** is a plain-text or HTML body (then `headers["content-type"]` is set). `null` is an empty body (204) |
| `events`, `end` | only in `sse/` files, instead of `body` (section 5) |

`scenarios/index.json` has `scenarios` and `aliases`: a map of short names (`member`, `nonmember`, `onboarding`, `signedout`) to scenario names. Look a name up in `aliases` first, then use it as it is. An unknown name is a mistake in the launch arguments: stop the app with a message.

## 2. `index.json`

```json
{
  "v": 1,
  "scenario": "lapsed",
  "extends": "member-default",
  "title": "Membership ended",
  "now": "2026-12-24T18:30:00.000Z",
  "timeZone": "Europe/London",
  "session": { "signedIn": true, "userRef": "c…", "username": "knightowl_88", "email": "knightowl_88@example.com", "planSkipped": false },
  "routes": [
    { "method": "GET", "path": "/api/me/games", "query": { "result": "win" }, "file": "GET_api_me_games__result=win.json" },
    { "method": "GET", "path": "/api/me/games", "file": "GET_api_me_games.json" },
    { "method": "GET", "path": "/api/games/{ref}", "file": "GET_api_games_{ref}.json" }
  ],
  "sockets": [{ "name": "friend-game-checkmate", "file": "socket/friend-game-checkmate.json", "title": "…" }]
}
```

`extends` is the name of another scenario or `null`. `file` is relative to the folder of the `index.json` that lists it.

`session` is what the app starts with; it is **not** inherited, every scenario has its own. `signedIn: false` means no Clerk session (the other fields are `null`). `planSkipped: true` means that the person pressed "Not Now" on the plan step: the app keeps that flag on the device, no endpoint returns it.

## 3. Matching, exactly

Input: the request's method, path, query and JSON body. Do this:

1. **Normalise.** Upper-case the method. Take the path without scheme, host, query and trailing slash. Split it at `/`, then percent-decode each segment. Percent-decode the query values.
2. **Chain.** Make the list: the scenario, the scenario it extends, and so on until `extends` is `null` (at most 4).
3. **Search.** For each scenario of the chain, in that order, go through `routes` **from top to bottom**. Take the **first** route for which all of this is true:
   - `method` is equal;
   - `path` has the same number of segments, and each segment is either equal (case-sensitive) or a `{name}` placeholder, which accepts any one segment that is not empty;
   - every pair in `query` (when present) is in the request with exactly that value. The value `"*"` accepts any value that is not empty. Query names of the request that the route does not list are ignored;
   - every pair in `body` (when present) is equal to a **top-level** field of the request's JSON body: same type, same value. A body that is no JSON object has no fields.
4. **Answer** with that route's `file`, read from the folder of the scenario where the route was found. Stop.
5. **No route:** answer 404 with `{"error":{"code":"not_found","message":"Not found.","requestId":"fixture"}}` and write `No fixture: GET /api/…` to the log. A UI test should fail on that line.

The routes are already sorted (a real value before `{ref}`, more conditions before fewer), so there is nothing to rank. A path that has a route with `query` or `body` also has one without, here or in a parent. The exceptions are the endpoints whose parameter the server requires: `/api/positions` (`collection`), `/api/openings/index` (`family`), `/api/tournaments` (`tab`), `/api/practice/context`, `/api/search` and `/api/me/search` (`q`; any text is answered). A route of the child scenario always wins over the parent, also when the parent's path is more exact.

Pseudo code:

```
func answer(method, path, query, body, scenario):
    s = scenario
    while s != null:
        for r in index(s).routes:
            if r.method == method and pathMatches(r.path, path)
               and all(q in r.query: q.value == "*" ? query[q.name] is not empty : query[q.name] == q.value)
               and all(b in r.body: body[b.name] == b.value):
                return read(s + "/" + r.file)
        s = index(s).extends
    return notFound
```

The answers have no memory apart from `then` and `echo`: after a purchase `GET /api/me` still says what the scenario says. To show the time after it, start the next scenario (`non-member`, then `store-member-ios`).

### Optional extras on a route

An app that ignores these still gets a valid answer.

| Field | Meaning |
|---|---|
| `then` | list of files. The first request gets `file`, the second `then[0]`, and so on; the last one repeats. Used for polling: a review that finishes, a purchase that becomes active, an import that moves. Count per route, from the start of the app |
| `echo` | how to put values of the request into the answer, so that an outbox or a settings switch behaves. Two forms: `{ "op": "merge", "from": "patch", "into": "data.prefs" }` deep-merges the request body's object at `from` into the answer's object at `into`. `{ "op": "each", "from": "attempts", "into": "data.results", "copy": ["clientAttemptId"] }` answers one item per item of the request: item `k` is a copy of `into[min(k, last)]` with the fields in `copy` taken from request item `k`. `from: ""` is the whole request body |
| `kind` | `"sse"`: `file` is a stream (section 5). With `then`, the second question gets the second stream |

## 4. Adding or changing data

The JSON is written by `src/` so that dates, labels, positions and reviews stay consistent. **Do not edit files in `scenarios/` by hand**: the next build replaces them.

```
pnpm --filter @repo/native-fixtures build         # writes scenarios/
pnpm --filter @repo/native-fixtures test          # schemas, chess, dates, names, and "the build is up to date"
```

To add an answer: open `src/scenarios/<scenario>.ts` and add one line with the endpoint's id from the registry (`@repo/contracts/http/registry`), for example `s.ok("me.badges", badges())`, or `s.error("me.badges", "rate_limited", { retryAfterSec: 12 })`. The build checks each body with that endpoint's schema and stops with the field that is wrong.

A new endpoint in the registry makes the test "member-default answers everything the apps call" fail until it has an answer (or is in `WEB_ONLY` in `src/scenarios/client.ts`).

Two scripts are run by hand, rarely: `analyse` (Stockfish evaluations of the games into `data/analysis.json`) and `copy-content` (help and legal texts of the website into `data/content.json`).

## 5. Coach streams (`sse/`)

```json
{
  "status": 200,
  "headers": { "content-type": "text/event-stream" },
  "events": [
    { "afterMs": 180, "id": "0", "event": "meta", "data": {} },
    { "afterMs": 620, "id": "3", "event": "sentence", "data": { "i": 0, "text": "…", "verified": true, "checks": [] } }
  ],
  "end": "close"
}
```

Wait `afterMs` after the previous event (the first: after the request), then deliver the event as if these three lines had arrived: `id: 3`, `event: sentence`, `data: <data as one line of JSON>`. After the last event: `end: "close"` ends the response normally, `end: "cut"` drops the connection with an error, without a `done`. UI tests may divide every `afterMs` by ten.

| Question sent | Stream |
|---|---|
| any | `coach-answer`: five sentences, an arrow, quota, `done`. The second question gets `coach-plan` |
| `kind: "whatif"` | `coach-what-if` |
| `chipKey: "legend_style"` | `coach-legend` |
| the text `test retraction` | a sentence is taken back and replaced |
| `test error` | two sentences, then an `error` that can be retried |
| `test cut` | two sentences, then the line is dead |
| `test fallback` | the plain engine text, not counted |
| `test last-answer` | the last answer of the day: the quota goes to 0 |

## 6. Socket scripts (`socket/`)

A script plays the realtime server for one story. It is linear.

```json
{
  "v": 1, "name": "draw-offer", "title": "…", "start": "command", "open": "/game/c…",
  "hello": { "bootId": "fixtureBoot1", "useq": 40, "serverNow": 1798137000000 },
  "always": { "clock:ping": { "ok": true, "c": "$c", "s": "$now" }, "game:leave": { "ok": true } },
  "steps": [
    { "do": "wait", "t": 0, "command": "game:join", "payload": { "ref": "c…" } },
    { "do": "ack", "t": 40, "afterMs": 40, "payload": { "ok": true, "state": {} } },
    { "do": "emit", "t": 2540, "afterMs": 2500, "event": "move:applied", "payload": {} }
  ]
}
```

**Steps**

- `wait`: stop until the app sends `command`. It fits when every field in `payload` is equal in what the app sent (deep equality; other fields are ignored).
- `ack`: `afterMs` after the step before, answer the command of the last `wait`.
- `emit`: `afterMs` after the step before, send `event` with `payload` to the app.
- After a `wait` the time counts from the moment the command arrived. `t` is the planned time of the step since the start of the script, in ms.

**On connect** send `session:hello` with `hello`. No script is running yet.

**A command arrives.** Take the first that fits:

1. the script that runs is at a `wait` and the command fits: go on;
2. the first step of a script with `start: "command"` fits: start that script, drop the one that ran. Go through the scenario's `sockets` in order, then those of the scenario it extends, and so on; a name that was already seen is skipped;
3. its name is in `always` (of the running script, or of any script when none runs; they are all the same): answer with that;
4. otherwise answer `{ "ok": false, "code": "internal", "message": "Not in the script" }` and write `No fixture: socket <command> <payload>` to the log.

So the app only has to open a screen: joining the game of `draw-offer` starts `draw-offer`, and a reconnect in the middle of a game starts its script again. A script with `start: "name"` waits for nobody: start it when its name is given at launch (suggested: iOS `-RCSocket <name>`, Android `rc_socket=<name>`), as soon as `open` is on the screen. With a name, use only that script in rule 2.

**Two replacements** before a payload goes to the app:

1. A string that starts with `$` is a field of the command that was received: `"$clientMoveId"`, `"$c"`. `"$now"` is the server's clock in ms.
2. **Time.** Every whole number of 1,000,000,000,000 or more is a moment (epoch ms), planned for a script that starts at 2026-12-24T18:30:00.000Z = 1798137000000. Add the delay: `(the clock now) - (1798137000000 + t)`, where `t` is that of the step and "the clock" is the app's own clock. This is also right for a frozen clock: it always says 18:30:00, so a grace time of 30 s still ends 30 s from "now". Small numbers (durations, remaining clock times) never change.

**What the app must send in the game scripts:** the moves of the script. A UI test reads them from the `wait` steps (`payload.uci`); a person sees the expected command in the log.

| Script | Open | Story |
|---|---|---|
| `friend-game-checkmate` | `/game/{ref}` | Opera Game position against `vera_b`: study, both ready, 15 plies, 17.Rd8 mate, result, then the review from "queued" to "done" |
| `queue-match-found` | `/play` | join 5+3 with the position of the day, matched after 6 s, study, 25 plies, the opponent resigns, new ratings |
| `queue-no-opponent` | `/play` | join 1+0, wider range after 20 s, timeout after 60 s |
| `opponent-disconnects-returns` | `/game/{ref}` | gone for 9 s with a grace time, back, you mate |
| `opponent-abandons` | `/game/{ref}` | gone and not back: you win |
| `draw-offer` | `/game/{ref}` | you offer, declined; the opponent offers, you accept |
| `rematch` | `/game/{ref}` | you mate, the opponent offers a rematch, you accept, new game with the other colour |
| `arena-pairing` | `/tournaments/christmas-eve-arena` | watch, a standings change, find a match, paired after 7 s, win, +2 points, new standings |
| `review-progress` | `/review/{ref}` | by name: a review from "queued" to "done" with evaluations in steps of eight plies |
| `live-middlegame` | `/game/{ref}` | both clocks, your move, nothing more happens. For screenshots |
| `spectate` | `/game/{ref}` | you watch two other people: eight moves, one ply late, then White resigns. `live:list` names this game in every script |

The HTTP side fits: `GET /api/games/{ref}` gives the state in which the app finds each game, and `GET /api/review/{ref}` the finished review (games that end early stay "queued").

## 7. Scenarios

| Scenario | Extends | What it is |
|---|---|---|
| `member-default` (`member`) | | four weeks of games, reviews, training, coach threads, an arena tonight |
| `screenshots` | `member-default` | for the stores: 12 cards with 4 due, five patterns with one far ahead, one of three plan steps done, no imported game and no living player on the listed screens |
| `heavy-user` | `member-default` | hundreds of games and players, names at their limits, big numbers. All long games open the same long review |
| `empty` | `member-default` | a member with no game, card, import or arena |
| `new-user` (`onboarding`) | `empty` | signed in, onboarding not finished |
| `non-member` (`nonmember`) | `new-user` | onboarding done, plan skipped; members' endpoints answer 402 `trial_available` |
| `trial`, `trial-ended` | `member-default` | in the trial; trial over (402 `trial_used`) |
| `lapsed`, `paused` | `member-default` | 402 `expired`; 402 `paused` |
| `payment-problem`, `payment-failed` | `member-default` | in the grace period, still a member; 402 `payment_failed` |
| `store-member-ios`, `store-member-android` | `member-default` | membership managed by `app_store`, `google_play` |
| `signed-out` (`signedout`) | `member-default` | public catalogue; the rest answers 401 |
| `errors` | `member-default` | every endpoint fails in a way it really can, in turn (`then`) |
| `errors-401`, `-402`, `-403`, `-404`, `-409`, `-422`, `-429`, `-500`, `-502`, `-html` | `member-default` | one kind of failure for the whole app (`-401` where an account is needed, `-402` where a membership is, with the five reasons in turn). `-html` is an HTML 404 instead of JSON |
| `maintenance`, `maintenance-soon` | `member-default` | the notice and 503; the notice before it starts |
| `update-required`, `update-available` | `member-default` | this version is too old; a newer one exists |

**Store pictures.** `docs/native/store/screenshots.md` asks for a game that turns at move 24 with a rook move. The game here (against `tal_fan_77`) is lost by 19.Qd2 instead of 19.Rxf5, and the coach is asked about that move. The largest pattern is called "Missed free pieces", the product's own label for loose pieces.

**Images** are never an address on the internet: `fixture://images/<name>` means the picture `<name>` of the debug bundle. When the bundle has none, show what the app shows for a person without a picture (initials, the placeholder). The names in use: `avatar-knightowl`, `avatar-tal`, `avatar-vera`, `avatar-lucena`, `avatar-zoe`, `avatar-bishop`, `legend-<slug>` for the legends who have a portrait, and `share-card`. The pictures are in `images/<name>.jpg`: copy that folder into the debug bundle too. They show the app's own chess pieces and logo, no person: 256 × 256, the share card 1200 × 630.
