# 04 · Chess logic and engines on the device

Written 2026-12-24 from branch `native-apps`. The code is the source of truth; where a plan disagrees, the code won.

Path prefixes: `GC` = `packages/game-core/src`, `TR` = `packages/chess-training/src`, `AN` = `packages/chess-analysis/src`, `CT` = `packages/contracts/src/http`, `FX` = `packages/chess-fixtures`, `W` = `apps/web`, `CJ` = chess.js 1.4.0 `dist/esm/chess.js`.

Companion file: **`04-chess-vectors.json`** (next to this file). It holds golden vectors made by running the real TypeScript modules. Both platforms must pass all of it (section 12).

Other specs own the screens: live games and socket `03`, trainer `07`, review and Practice UI `08`, lessons, drills and legend games `09`, create-game bodies `10`, stores `12`.

---

## 1. Decisions in short

1. **Bot games and Practice run on the device.** The server stores checkpoints and checks the result. It has no endpoint that plays a bot move, and does not check which engine played.
2. **Do not ship Stockfish in the store binaries.** Bundle an engine with an MIT licence. First choice: a pinned fork of **Chal** (C99, 1 file, 120 KB built). Second choice: **Patricia** (C++20). Section 11 has the evidence and the one owner decision.
3. **Port the chess.js rules one to one** to Swift and to Kotlin. Do not use a chess library: the server refuses a result when its rules disagree, and the libraries checked do disagree (section 11.5).
4. **Keep the wire values.** `botElo` stays 400 to 2200 in steps of 100. Only the table that turns an Elo into engine settings changes, and it must be calibrated again (section 4.5).
5. **Bot games need no backend change** apart from what `02` says about bearer tokens (already accepted).

---

## 2. Where engines run today

| Use | Where | Engine | Source |
|---|---|---|---|
| Bot moves, hints, draw answers | browser Web Worker | Stockfish 18 lite, single thread, WASM (Stockfish.js 18.0.5) | `W/features/game/local/useBotEngine.ts`, `W/features/engine/*` |
| Practice | the same worker | the same | `W/features/practice/usePracticeEngine.ts` |
| Trainer, lessons, drills, key moments | client, **no engine**: chess.js and stored answers | none | section 8 |
| Game review, puzzles, accept lists | server, `apps/analysis-worker` | native Stockfish 18 as a separate process | not on device |
| Coach what-ifs | server, `POST /engine/analyse` (signed, internal only) | the same process | `apps/analysis-worker/src/engine/interactive.ts` |

- "Bot games run entirely in the browser and never touch the socket server" (`W/features/game/local/useLocalGame.ts:3-23`). The socket answers `forbidden` for them (`03`).
- The internal analysis endpoint allows one search at a time, a queue of 4, and at least 50,000 nodes. It shares one CPU with batch analysis. It cannot carry bot games.

### 2.1 Requirements for the native engine host

One engine instance per app, used by bot games and Practice. Wrap it in a Swift `actor` or a Kotlin class with a single-thread dispatcher.

| Rule | Value | Web source |
|---|---|---|
| Hash | 16 MB | `W/features/engine/uci.ts:221` |
| Start timeout | 8 s, then show "Engine didn't start." with Retry | `uci.ts:215` |
| Cap on one search | send stop at 3,000 ms and use the best move so far | `GC/constants.ts:75` |
| Hang | no answer 5 s after stop: throw the engine away and create a new one | `uci.ts:220` |
| Idle | free it 60 s after the last user leaves | `EngineProvider.tsx:22` |
| Position input | always **start FEN plus the full move list**, never the current FEN (repetitions) | `uci.ts:100` |
| New game | clear the hash before the first search of another game | `uci.ts` |
| Settings | every search carries its own settings; nothing is left over from the last one | `useBotEngine.ts` |
| Scores | from the side to move; `mate > 0` = the side to move mates | `uci.ts:27` |
| Cancel | on undo, resign, leaving the screen, and app to background | `useLocalGame.ts` |

Lines (MultiPV): keep the newest exact line for each rank; a bound (`lowerbound`/`upperbound`) never replaces an exact line of the same depth.

Interface to build over the C engine:

```c
typedef struct rc_engine rc_engine;
typedef struct { char uci[6]; int has_mate; int mate; int cp; int depth; } rc_line;

rc_engine *rc_engine_new(int hash_mb);
void       rc_engine_free(rc_engine *);
void       rc_engine_new_game(rc_engine *);
/* start_fen + moves ("e2e4 e7e5"); nodes 0 = no limit; movetime_ms 0 = no limit; multipv 1..4.
   Returns the number of lines written (0 = no legal move, <0 = error). Blocking: call it off the main thread. */
int        rc_engine_search(rc_engine *, const char *start_fen, const char *moves,
                            uint64_t nodes, int movetime_ms, int multipv, rc_line out[4]);
void       rc_engine_stop(rc_engine *);   /* safe from any thread */
```

Lifecycle: a search takes milliseconds, so no background mode or service is needed. When the app goes to the background, stop the search, write the journal and send a checkpoint (section 6).

Copy: the opponent is shown as "Engine {elo}" (`W/lib/games/legend-opponent.ts:27`), so no screen of a bot game names Stockfish. In Practice drop the download percentage: "Starting the engine".

---

## 3. Bot games: life of a game

Create, checkpoint, complete (bodies in `CT/games.ts`, limits in `CT/registry/games.ts`):

| Call | Limits | Notes |
|---|---|---|
| `POST /api/games` | member, `Idempotency-Key` UUID, 20 per 600 s, body ≤ 4,096 B | `mode` `BOT` or `LEGEND_BOT`; 201 `{game: GameSnapshot}` |
| `GET /api/games/{ref}` | | `{snapshot}` |
| `POST /api/games/{ref}/checkpoint` | 60 per 60 s, ≤ 8,192 B | 204. An older `rev` is also 204 and ignored. `rev` more than 64 ahead: 409 `{reason:"rev_gap"}`. Illegal moves: 422 `illegal_moves` |
| `POST /api/games/{ref}/complete` | ≤ 16,384 B | `{status, outcome, method, analysis, comparison, legend?}`; a repeat is answered with header `Idempotent-Replayed: true` |
| `GET /api/games/{ref}/pgn` | member | 409 `not_finished` before the end |

Create fields: `start` (`initial`, `random_position`, `legend{legendRef}`, `position{positionRef}`, `opening{openingRef}`, `legend_position{slug}`, `shared{code}`; default `random_position`), `color` `w|b|random|auto` (default `auto` = the opening's or legend's side, else the side to move), `botElo` 400–2200 step 100, `tc` `{initialSeconds 15–10800, incrementSeconds 0–180}` or `null` = untimed (default 600+0), `parentGameRef`, `reason` `new|rematch|restart|next`, `entry`.

Bot games are always unrated. Rematch swaps the colours, restart keeps them. A rematch sends `{mode:"BOT", parentGameRef, reason:"rematch", tc}`; after 20 s without an answer the button can be pressed again.

```
checkpoint: { rev ≥ 1, moves: ["e2e4", …], clocksMs: […], assists: { hints, undos } }
complete:   { rev, moves, clocksMs, result: "w"|"b"|"draw"|"aborted", method, assists,
              endedAtClient, finalClocksMs?: { w, b } }
```

`moves` are UCI, lower case, and castling is the king's move (`e1g1`). `clocksMs[i]` is the mover's remaining time after move `i`. An untimed game sends `[]`.

### 3.1 Local runner (`GC/local/runner.ts`)

State: `rev`, the start FEN, moves, `clocksMs`, `before[]` (the clocks before each move), assists, `ended`, `paused`.

- `rev` goes up by 1 for a move by either side, an undo, and each new hint level. Ending a game does not change it.
- **Clocks start after two plies.** The first two plies record the full initial time. After that the mover is charged `now − turnStart`, with no lag credit. At 0 or less the flag falls. The increment is added after a legal move.
- Flag timer: remaining time + 20 ms (`GC/constants.ts:33`). A move that arrives after the flag loses on time too. The result comes from `flagOutcome` (section 9.5).
- **App hidden:** the human's clock pauses while it is their turn; on return `at` moves forward by the hidden time. The bot does not move while hidden.
- **Resign:** the bot wins, `resignation`. **Abort:** only below 2 plies: `aborted`.
- `result.ply` is absolute: `startPly + plies`.
- Refusals: `not_your_turn`, `illegal`, `promotion_required`, `ended`, `not_allowed`, `study`.
- No premoves in bot games.

### 3.2 Bot turn (`useLocalGame.ts:455-475`)

1. Start the search when it is the bot's turn, the app is visible, and any study phase is over.
2. Choose the move (section 4.3).
3. Wait the **think delay**, then play it. The bot's clock runs during search and delay.
4. If the engine fails or returns an illegal move, play the first legal move in chess.js order.

Think delay (`GC/local/drawPolicy.ts:28-45`), `rand` uniform in [0, 1):

```
untimed: 450 + rand × 400
timed:   raw = 450 + rand × 400 + (legalMoves > 30 ? 150 : 0)
         delay = min(max(raw, 300), min(2000, 0.02 × remainingMs))
```

With little time the upper bound wins, so the bot moves fast.

### 3.3 Draw offers (`useLocalGame.ts:641-682`)

- Allowed from 2 plies. Show the toast `engine_draw_offered` at once: "Draw offered. The engine is thinking it over."
- The bot answers `1500 + rand × 1000` ms after the offer. It accepts only when **plies ≥ 60 and |eval| < 30 cp** from a full-strength 20,000-node search. No evaluation: it declines.
- Declined: toast `engine_declined_draw`, "The engine declined the draw. You can offer again in {1 move | N moves}."; next offer allowed at absolute ply `offerPly + 4`. Sooner: toast `draw_cooldown`, "You can offer again in {1 move | N moves}."
- Moving while an offer is open withdraws it. The bot never offers a draw. All toasts: `03`.

### 3.4 Undo (`runner.ts:271-309`)

- Your turn: takes back 2 plies (the bot's reply and your move). Bot thinking: 1 ply, and the search is cancelled.
- Refused when there are not enough moves, when the first removed ply is not yours, or after the end. No limit on the number.
- Clocks go back to the values recorded before your move, and run only if at least 2 plies remain.
- `rev + 1`, `assists.undos + 1`. Toasts: "Took back 11.Bxb5+ and 11…Nbd7.", one move alone, or "Took back your last move." (`W/features/game/local/hints.ts:69`).

### 3.5 Hints (`GC/bot/hints.ts`, `W/features/game/local/hints.ts`)

- Only on your turn. Search: full strength, 1 line, 300 ms.
- Two levels per position. The position key is the first four FEN fields. After level 2 the button repeats level 2 and is not counted.
- Each **new** level: `assists.hints + 1` and `rev + 1`. Cache the best move by position; clear the cache above 64 entries.

| Level | Text |
|---|---|
| 1 | "Hint 1 of 2: look at your knight." For a pawn: "look at your pawn on e4." |
| 2 | "Hint 2 of 2: play Nf3." Castling: "castle short, O-O." or "castle long, O-O-O." |

Level 2 also draws an arrow in `#0369a1`. Practice uses other words (`08` §11.2).

### 3.6 Before sending `complete`

The server replays the game and refuses a result that is not true (`GC/adjudicate.ts:80`): 422 `{details:{reason:"claim_mismatch", why}}`. Keep these true:

- If the last position ends the game, `method` must be exactly what `detectEnd` gives (section 9.4), with the right winner. The game may not continue after an ended position.
- Clocks: one value per move; `0 ≤ v ≤ initial + increment × n`; and `v ≤ previous value of the same side + increment + 50 ms`.
- A loss on time by the bot must fit the server's own wall clock (tolerance 1,000 ms).
- `aborted` only below 2 plies. An untimed game has no timeouts. The bot never resigns.

Port `adjudicate` too, and run it before sending in debug builds.

---

## 4. Bot strength

### 4.1 Today's ladder (`GC/bot/strength.ts:23`, measured in `GC/bot/calibration.json`, 2026-11-18)

| Elo | Stockfish setting | Nodes | Lines | Weakening: alt % / max loss / random % | Measured |
|---|---|---|---|---|---|
| 400 | Skill 0 | 100 | 4 | 0.60 / 300 cp / 0.41 | 352 ± 110 |
| 600 | Skill 1 | 250 | 4 | 0.60 / 250 / 0.31 | 554 ± 101 |
| 800 | Skill 2 | 500 | 4 | 0.60 / 200 / 0.21 | 833 ± 81 |
| 1000 | Skill 3 | 750 | 3 | 0.60 / 150 / 0.20 | 1010 ± 72 |
| 1200 | Skill 5 | 1,050 | 3 | 0.60 / 120 / 0.14 | 1205 ± 51 |
| 1400 | UCI_Elo 1400 | 20,000 | 1 | none | anchor |
| 1600 | UCI_Elo 1520 | 40,000 | 1 | none | 1575 ± 50 |
| 1800 | UCI_Elo 1790 | 70,000 | 1 | none | 1765 ± 74 |
| 2000 | UCI_Elo 2140 | 120,000 | 1 | none | 2035 ± 98 |
| 2200 | UCI_Elo 2340 | 250,000 | 1 | none | 2186 ± 111 |

These numbers are on the web's own scale: 1400 is pinned, the rest is measured against it. They are not FIDE or CCRL ratings.

### 4.2 Choosing the rung

- `ladderRow(elo)`: the nearest rung, a tie goes down (1300 → 1200) (`strength.ts:87`). With no `botElo` use 1200.
- `defaultBotElo(rating)`: round to 100, clamp to 400–2200, `null` → 1200 (`strength.ts:94`). 1184 → 1200, 1149 → 1100, 150 → 400, 2900 → 2200.
- Practice: `PRACTICE_BOT_ELO` 1400; the server sends `botElo` in the context (`CT/practice.ts`).

### 4.3 Move choice (`strength.ts:227-271`): port exactly

```
chooseBotMove(ref, ply, fen, row, lines, engineBest):
  if lines is empty: first legal move in chess.js order, or "" when there is none
  best = lines[0]
  if best.mate > 0: return best
  if row has no weakening:
     return engineBest when the engine weakens itself and engineBest is legal, else best
  rng = mulberry32((fnv1a32(ref) + ply) mod 2^32)       // ply = startPly + plies played
  r = rng()
  if r < randomPct:
     moves = legal moves in chess.js order that do not allow mate in one
     return moves empty ? best : moves[floor(rng() × count)]
  if r < randomPct + altPct:
     alts = lines[1..3] with score(best) − score(line) < maxLossCp, not allowing mate in one
     if alts not empty: return alts[floor(rng() × count)]
  return best

score(line) = mate > 0 ? 100000 − mate : mate < 0 ? −100000 − mate : cp
```

"Allows mate in one": play the move, then see if any reply is checkmate (`strength.ts:193`).

```
fnv1a32(s):  h = 0x811c9dc5; for each UTF-16 code unit c: h = (h XOR c) × 0x01000193 mod 2^32
mulberry32(a), each call, all in 32 bits:
  a = a + 0x6d2b79f5;  t = a
  t = (t XOR (t >>> 15)) × (t OR 1)
  t = t XOR (t + (t XOR (t >>> 7)) × (t OR 61))
  return (t XOR (t >>> 14)) as unsigned / 4294967296
```

Use `UInt32` with `&+` and `&*` in Swift, and `UInt` or `Int` with `ushr` in Kotlin. The seed for Practice is `practice:<source>`, where source is `game`, `position` or `fen`.

The same game reference and ply give the same choice. That is why the order of legal moves matters (section 9.3).

### 4.4 What a different engine changes

Chal has no `UCI_Elo` and no Skill Level, so all weakening is ours. That is good: one mechanism, the same on both platforms.

I built Chal 2.0.0 and played it against our own rungs (Stockfish 18 lite WASM with the exact settings above, 40 games each, openings from `FX/calibration/openings.epd`):

| Chal at | Nodes, typical | Against rung | Won / drawn / lost | Elo difference |
|---|---|---|---|---|
| depth 1 | about 50 | 1400 | 29 / 2 / 9 | +191 |
| depth 2 | about 100 | 1400 | 36 / 1 / 3 | +407 |
| depth 4 | about 1,300 | 1400 | 40 / 0 / 0 | far above |
| depth 9 | about 7,000 | 2200 | 27 / 2 / 11 | +147 |

With 40 games the error is about ± 110. The result is still clear:

- Strength is more than enough. The 2200 rung needs a few thousand nodes, a few milliseconds on a phone.
- **Rungs up to 1400 cannot be made with a node limit alone.** Even depth 1 is stronger than 1400, and about equal to 1600. They need the weakening layer.

### 4.5 Native ladder and its calibration

Keep the row shape and the algorithm of 4.3. Give every rung up to 1600 a `weaken` block; above that use nodes only. Starting values for tuning, **not calibrated**:

| Elo | Nodes | Lines | alt % / max loss / random % |
|---|---|---|---|
| 400 | 200 | 4 | 0.55 / 400 / 0.45 |
| 600 | 200 | 4 | 0.60 / 300 / 0.36 |
| 800 | 300 | 4 | 0.60 / 250 / 0.28 |
| 1000 | 400 | 4 | 0.60 / 200 / 0.22 |
| 1200 | 600 | 4 | 0.55 / 150 / 0.16 |
| 1400 | 800 | 3 | 0.45 / 120 / 0.10 |
| 1600 | 800 | 3 | 0.30 / 80 / 0.04 |
| 1800 | 150 | 1 | none |
| 2000 | 700 | 1 | none |
| 2200 | 3,500 | 1 | none |

Tuning works because `randomPct` lowers strength steadily.

Calibrate with the existing harness `W/scripts/calibrate-bots.ts` (`run --out <dir> [--concurrency N] [--max-minutes N]`, `report --out <dir> [--write]`). It plays 200 games per neighbouring pair and 100 per cross-check, with a tolerance of ± 75. It needs a new mode (section 13): one side is a **native UCI binary** of our fork, the other the present WASM ladder. Play each new rung against the old rung of the same Elo and aim for 50 %. Then "Engine 1200" feels the same on web and phone. Run it on a development machine, never on the Oracle servers.

Check centipawns too. The draw rule (30 cp) and `maxLossCp` were chosen with Stockfish's scale. Compare both engines' scores on `FX/grades/positions.jsonl` and apply one scale factor inside the host if they differ.

Ship the table as a data file with the engine version in it. It must change only together with the engine.

---

## 5. Legend games

Same engine, ladder and runner as any bot game. The engine does **not** know or imitate the legend's moves. Wire mode is `BOT`, with a `GameSnapshot.legend` block. `09` §6 has the screens, copy and result fields.

- Study phase: 30 s, only for `reason:"new"` when `entry` is not `next`. The runner refuses moves with `study`, and the engine waits (`runner.ts:216-222`).
- Elo: send `botElo` when the member has a saved bot strength. Without it the server takes the parent game's Elo, then the displayed rating, the onboarding rating, the middle of the onboarding band, and last 1400 (`W/lib/games/legend.server.ts:511-518`).
- Hint and Undo are off until the member turns assists on.
- **Spoiler rule:** the legend's move is not in the snapshot. It arrives only with the answer to `complete`. Never compute or guess it earlier. `GC/legend/found-move.ts` therefore runs on the server only.

---

## 6. Saving, resuming, offline

Journal (`GC/local/journal.ts`), one per game, key `rc:bot:<ref>`. On native: one file or database row per game, written atomically after every change.

```
v 1: { rev, moves[], clocksMs[], startedAt, assists{hints,undos}, updatedAt,
       running?: { side, ply, ms },     // the clock that was running when it was saved
       pendingComplete?: <complete body>, completeAcked? }
```

- **Checkpoint** every 10 plies, and when the app goes to the background. On iOS wrap that request in `beginBackgroundTask`; on Android hand it to WorkManager. The journal is written first, so a lost checkpoint costs nothing.
- **Opening a game:** `GET /api/games/{ref}`, then `chooseResume` (`journal.ts:99`): use the journal when its `rev` is higher, or equal with `running` or `pendingComplete`. Otherwise use the snapshot. If the server says the game has ended, the server wins.
- **`complete` retries:** after 1, 4 and 15 s (`W/lib/api/mutations/games.ts:29`), then on every app start and when the network returns. 403, 404, 409 and 422 are final: drop the entry and load the server's state. Keep everything else. Delete entries older than 7 days.
- **Creating** a bot game needs the network: the server gives the reference and start position. **Playing and finishing** works offline.
- Rebuild a game by replaying all moves from the start FEN. Loading the last FEN loses the repetition count.

---

## 7. Practice

The same engine host and move choice; untimed, nothing is written on the server.

- `GET /api/practice/context` with exactly one of `game` (plus optional `ply` 0–1200), `position` or `fen` gives `{source, fen, sideToMove, humanColor, title, fromLabel, botElo, backHref, compareHref, planLine}` (`CT/practice.ts`).
- Engine reply: at least the untimed think delay, counted from the start of the search.
- Take back (`W/features/practice/runner.ts:94`): 1 ply if you moved last, else 2; never remove the engine's opening move.
- Hint: section 3.5 search. Text from `W/features/practice/hint.ts` at once, then the coach template (`AN/coach/hint.ts`, deterministic, port it), then `POST /api/coach/hint` when online.
- No evaluation bar and no engine lines are shown anywhere while playing or practising. So the only local evaluations are the hint and the draw answer.

---

## 8. Who grades what

**The client judges every move at once, with chess rules and stored answers. No engine is involved.** The server checks the report and computes schedules and ratings.

| Exercise | Correct when | Alternatives | Source |
|---|---|---|---|
| Puzzle, bank card | the UCI equals the solution ply | first user move in `accept`; or any mating move where the stored move mates | `W/features/train/validate.ts:134-142` |
| Opening drill | the UCI equals the line's move | the same position reached: first four FEN fields equal (`transposition`) | `TR/opening/accept.ts:57` |
| Lesson checkpoint | the UCI equals `step.uci` | `alsoAccept` | `TR/lesson/machine.ts` |
| Review key moment | the UCI equals the best move | `moment.accept`; **no** mate rule | `W/features/review/moments.ts:51` |

### 8.1 Puzzles and bank cards

Prepare (`validate.ts:91-122`): play `setup[0]` if there is one; play the whole solution. If any ply is illegal the item is broken: skip it. `accept` keeps only legal moves that differ from the first solution move. `matePlies` = the even plies whose stored move gives mate.

Judge, in this order:

1. equals `solution[ply]` → `best`
2. `ply == 0` and in `accept` → `accept`
3. `ply` is a mate ply and the move played gives mate → `accept` (at **any** user ply, not only the first)
4. otherwise `wrong`

Compare in lower case with the promotion letter. A promotion without its letter is not a move.

An `accept` move ends the item at once: the stored line no longer applies. Where the lists come from (server): all other mating moves when the best move mates (at most 6); otherwise engine alternatives within 2 win-percent (at most 5 for a review position); rated puzzles have an empty list (`TR/extract.ts:125-134`).

The server recomputes with the same rules. A first "wrong" move that is really a solution, an accepted move or a mate is rejected as `bad_item` (`W/lib/train/attempts.server.ts`). So the native judge must agree exactly.

Suggested grade (`TR/grade.ts:24`): solution shown or any wrong move → Again; hint → Hard; else Good. Easy only by the member's own choice. Timers, states, texts and the outbox: `07` §7 to §9.

### 8.2 Opening drills

`exact` or `transposition` is right, a legal other move is `wrong`, and `illegal` is ignored. Wrong text: "{san} is a fine move, but it isn't the {short}." plus the idea if there is one. A drill grade is Good with no mistakes and no hints, else Hard. A line needs at least 4 plies (`TR/opening/line.ts:14`).

### 8.3 Lessons

Stars = `max(1, 3 − hints − shown)` (`TR/lesson/stars.ts:28`). Autoplay is 2,000 ms divided by the speed 1, 1.5 or 2.

---

## 9. Rules the app must compute itself

Everything below is chess.js 1.4.0 behaviour. The server runs the same version, so copy the quirks too.

### 9.1 Scope

Standard chess only. **No Chess960**: castling is fixed to king e1/e8 and rooks a/h, and the server skips Chess960 imports. No other variants. Start positions can be any legal FEN, with either side to move.

### 9.2 FEN

Reading (`CJ:1598-1703`): six fields; full move ≥ 1; half move ≥ 0; en passant `-` or `[a-h][36]`, rank 6 with White to move and 3 with Black; castling from `KQkq` or `-`; side `w` or `b`; 8 ranks of 8 squares, no two digits in a row; exactly one king each; no pawns on ranks 1 and 8. `load` fills missing last fields with `- - 0 1`. It does **not** check that castling rights fit the rooks and kings.

Writing (`CJ:1887-1985`): castling in the order `KQkq`. **The en passant square is printed only if an en passant capture is legal now.** After 1.e4 the FEN has `-`, not `e3`. FENs are compared as strings in places, so this matters.

Absolute ply of a FEN: `2 × (fullmove − 1) + (black to move ? 1 : 0)` (`GC/rules/chess.ts:68`).

### 9.3 Moves

Order of legal moves (used by the seeded bot, `CJ:2356-2490`):

1. Scan squares a8, b8 … h8, a7 … h1.
2. Pawn: one step, two steps, then captures (White: up-left, up-right; Black: down-right, down-left).
3. Other pieces, by direction, on the 0x88 board (index = row × 16 + file, row 0 is rank 8):
   knight −18 −33 −31 −14 18 33 31 14; bishop −17 −15 17 15; rook −16 1 16 −1; queen and king −17 −16 −15 1 17 16 15 −1.
4. Promotions: knight, bishop, rook, queen.
5. Castling last: king side, then queen side.
6. Then remove the moves that leave the king in check.

Castling needs the right, empty squares between, and a king that is not in, through or into check. For queen side castling the b-file square may be attacked. A right is lost when the king or that rook moves, or when the rook is captured on its home square.

Playing a UCI move: `^[a-h][1-8][a-h][1-8][qrbn]?$`, lower case. A promotion without a letter is refused. An extra letter on a normal move is accepted and dropped. King-takes-rook castling (`e1h1`) is refused.

SAN (`CJ:1705-1740`, `2990-3030`): add file, rank or both only when another **legal** move of the same piece type reaches the square; file first. Pawn captures `exd5`, promotion `=Q`, then `+` or `#`. Never "e.p.".

### 9.4 End of the game (`GC/rules/end.ts:22`)

Checked after every move, all automatic (no claims), first match wins:

| Order | Method | Exact rule |
|---|---|---|
| 1 | `checkmate` | the side that moved wins |
| 2 | `stalemate` | |
| 3 | `insufficient_material` | bare kings; one knight or one bishop in total; or only bishops, any number, all on one square colour |
| 4 | `threefold` | the same position for the 3rd time, start position included |
| 5 | `fifty_move` | half-move clock ≥ 100 |

Mate on the 100th half-move is mate. **Not** insufficient: two knights, knight against knight, knight against bishop, bishops on different colours.

**Position key for threefold** (`CJ:2625-2655`): pieces, side to move, castling rights, and the en passant file whenever an enemy pawn stands next to a pawn that just moved two squares. chess.js counts this **even if that capture is illegal because of a pin**. So the key is not the same as the FEN. The vectors have this case: the draw comes one move later than under FIDE rules.

The count starts with the start position and grows after every move.

### 9.5 Time (`GC/rules/insufficient.ts:29-36`)

When a side's time runs out, the other side wins (`timeout`) if it has a pawn, rook or queen, or at least two minor pieces. Else it is a draw: `timeout_vs_insufficient`. Two knights count as enough here.

### 9.6 Promotion and premoves

- `isPromotionMove` opens the picker. "Always queen" is a preference (`03`, `11`).
- Premoves (live games only): `premoveDests` (`GC/rules/chess.ts:223`) shows movement patterns that ignore blockers: pawn one step, two from the home rank, both diagonals; castling by rights. Legality is checked when the premove is played.

### 9.7 Small helpers

- Time class: `initial + 40 × increment` seconds: < 180 bullet, < 480 blitz, < 1500 rapid, else classical; no clock = untimed. Classical uses the rapid rating (`GC/rules/timeClass.ts:14-44`).
- Labels: `5+3`, `15s+0`; "Blitz 5+3", "Untimed"; "5 min + 3 s per move", "1 min per side".
- Clock text (`GC/clock/format.ts:6`): `0:00`; below 10 s one decimal, `0:09.6`; `m:ss`; `h:mm:ss`. Always round down. Countdown rings use whole seconds rounded up (`format.ts:21`). Colours: normal `#3d3229`, ≤ 60 s `#8a5a12`, ≤ 20 s `#a3412e`.
- Material: pawn 1, knight 3, bishop 3, rook 5, queen 9.
- Illegal move reason: `explainIllegal` (`GC/rules/explainIllegal.ts:94`), toast "That move isn’t legal: {text}". All cases are in `FX/rules/illegal-reasons.json`.

### 9.8 PGN

Take the PGN of a finished server game from `GET /api/games/{ref}/pgn`. Build it locally only for sharing while offline (`GC/pgn.ts:108`):

- Tag order: Event ("Replay Chess · Bot game", "Friend game", "Online game", "Tournament game"), Site, Date (UTC `yyyy.mm.dd`), White, Black, Result, TimeControl (`600+0` or `-`), Termination (`Normal`, `Time forfeit`, `Abandoned`), SetUp and FEN when the start is not standard, ECO, Opening, WhiteElo, BlackElo.
- Clock comments `{[%clk 0:04:12.3]}`, tenths rounded down. `10...` at the start with Black to move and after a comment. Lines wrap at 80.

The reviewed PGN with grades is a different format: `AN/pgn.ts`, described in `08`.

---

## 10. What to port, and what not

| Module | Native name (suggestion) | Tests to copy |
|---|---|---|
| chess.js: board, moves, FEN, SAN, end tests | `ChessRules` | `04-chess-vectors.json`, `FX/perft/positions.json`, `FX/pgn/rules/*.pgn` |
| `GC/rules/{chess,end,insufficient,material,timeClass,explainIllegal,describe}.ts` | `ChessRules` | `packages/game-core/test/{end,insufficient,explainIllegal,timeClass}.test.ts`, `FX/rules/illegal-reasons.json` |
| `GC/bot/{strength,hints}.ts` | `BotEngine` | `packages/game-core/test/strength.test.ts`, vectors `prng`, `botPicks`, `allowsMateInOne` |
| `GC/local/{runner,journal,drawPolicy}.ts` | `LocalGame` | `packages/game-core/test/local-runner.test.ts`, `W/features/game/local/*.test.ts` |
| `GC/clock/{clock,format}.ts` | `GameClock` | `packages/game-core/test/clock.test.ts`, vectors `clocks` |
| `GC/client/{reducer,viewState}.ts` | see `03` | `FX/socket/transcripts/*.json` |
| `GC/adjudicate.ts` (debug builds) | `LocalGame` | `packages/game-core/test/adjudicate.test.ts` |
| `GC/pgn.ts` | `Pgn` | `packages/game-core/test/pgn.test.ts` |
| `TR/{grade,mates}.ts`, `W/features/train/{validate,machine}.ts` | `Trainer` | `TR/{grade,mates}.test.ts`, `W/features/train/machine.test.ts`, `FX/puzzles/**` |
| `TR/opening/{accept,line,user-color}.ts`, `W/components/learn/line-drill-core.ts` | `Trainer` | `TR/opening/{accept,line}.test.ts`, `FX/learn/{italian-drill,transpositions,negative}.json` |
| `TR/lesson/{machine,stars,sentence}.ts` | `Lessons` | `TR/lesson/*.test.ts`, `FX/learn/opera-game.json` |
| `W/features/practice/{runner,hint}.ts`, `AN/coach/hint.ts` | `Practice` | `W/features/practice/*.test.ts`, `AN/coach/hint.test.ts` |
| `AN/{codec,winpct}.ts`, `W/features/review/{model,moments}.ts` | `Review` (`08`) | `AN/{codec,winpct}.test.ts`, `W/features/review/moments.test.ts` |

**Leave on the server:** move grading, accuracy, themes, weakness, card extraction, FSRS and puzzle rating (`07` §8.4 has a small preview), coach text and its checker, calibration, openings lookup, importing PGN.

Rules for the port: pure value types, no UI or network imports, no floating point in rules, 32-bit wrapping arithmetic in the PRNG. Swift: a local Swift package. Kotlin: a plain JVM module, so its tests run without an emulator.

---

## 11. Licensing

This is engineering advice with sources, not legal advice.

### 11.1 What the web does now

- The repository is MIT (`LICENSE`).
- `apps/web/package.json:98` depends on `stockfish` ^18.0.5, which is **GPL-3.0**. `W/scripts/build-engine-assets.mjs` copies the unmodified files to a folder `sf18-<hash>/`, with `COPYING` and `SOURCE.txt`. It runs as a separate program in a Web Worker and talks UCI text.
- `/licenses` names it, links the source and offers it in writing (`W/content/legal/licenses.ts:17,88-98`).
- The analysis worker runs native Stockfish as its own process, on our servers only. Running a GPL program as a service is not distribution (`apps/analysis-worker/NOTICE`).
- The launch check fails on any GPL or AGPL npm package except `stockfish` (`W/scripts/launch/lib/preflight/p18-licences.ts`).

### 11.2 Why this does not carry over to an app

On the web the browser downloads Stockfish as a separate file, and the user gets it under the plain GPL. In an app it would be compiled into, or shipped inside, one signed package under the store's terms.

- iOS apps cannot start a second process, so Stockfish would share the app's address space. The GNU FAQ treats shared address space as normally one combined program (<https://www.gnu.org/licenses/gpl-faq.html#MereAggregation>; I could not load the page itself and rely on quoted copies). Then the whole app would fall under GPLv3.
- Apple's standard terms do not let the user pass the app on: "You may not transfer, redistribute or sublicense the Licensed Application". The FSF says this conflicts with the GPL's ban on further restrictions, for "all versions of the GNU GPL and AGPL" (<https://www.fsf.org/news/2010-05-app-store-compliance>, <https://www.fsf.org/blogs/licensing/more-about-the-app-store-gpl-enforcement>).
- Apple removed GNU Go in 2010 after the FSF's complaint, and VLC in January 2011 after a VLC developer's complaint (<https://9to5mac.com/2011/01/07/vlc-for-ios-removed-from-the-app-store/>). The Stockfish team sued ChessBase over the GPL in 2021 and settled in 2022.
- On the other side, GPL chess apps are on the App Store today: Lichess (GPL-3.0-or-later, with Stockfish) and "Stockfish Chess" by one of Stockfish's authors. So Apple does not refuse them by itself. But those apps publish all their source, and any copyright holder may object. Ours is a paid product whose native code would have to be published.
- Google Play's terms do not have the same conflict, but the duty to publish the app's source stays.

### 11.3 Options

| Option | App Store | Play | Effect | Verdict |
|---|---|---|---|---|
| A. Link Stockfish, publish the app under GPLv3 | works in practice, disputed in law | fine | the native app's source must be GPL; anyone may rebuild it; permanent removal risk | only with a lawyer |
| B. Link Stockfish, keep the app closed | GPL violation | GPL violation | | **no** |
| C. Stockfish.js in a hidden web view, bundled | separate file, but still inside our package under Apple's terms | same | 7 MB, slow start, memory kills on Android, needs local file serving; the legal question stays | no |
| D. Stockfish.js downloaded at run time | against guideline 2.5.2 (no downloaded code that adds features) | risky | | **no** |
| E. **MIT engine, linked** | clean | clean | one notice; ladder calibrated again | **yes** |
| F. Engine on our server | clean | clean | no offline play; new public endpoint; one shared CPU today; delay on every move | fallback only |
| G. Our TypeScript logic in JavaScriptCore | clean (our MIT code) | needs another JS runtime | gives rules, **not** an engine: JavaScriptCore inside an app has no JIT and so no WebAssembly (<https://bugs.webkit.org/show_bug.cgi?id=265151>); two bridges | tests only |

`12` §6.9 lists server, web view and native Stockfish. **Option E replaces those three.**

### 11.4 Engines with permissive licences (checked on GitHub, 2026-12-24)

| Engine | Licence | Language | Notes |
|---|---|---|---|
| **Chal** 2.0.0 <https://github.com/namanthanki/chal> | MIT | C99 | 1,420 lines + a 50 KB network in the source. CCRL 40/15 about 3100. The author states the network was trained on 35 million positions of Chal's own games. Small project (47 stars, one main author) |
| **Patricia** 5.1 <https://github.com/Adam-Kulju/Patricia> | MIT | C++20 | about 3500 CCRL blitz. MultiPV, node limit, stop and Skill_Level 1–21 (500–3000 Elo) built in. 4.7 MB of networks, SIMD only for x86, so slower on ARM |
| 4ku <https://github.com/kz04px/4ku> | MIT | C++ | small |
| Renegade | MIT | C++ | large network |
| akimbo | MIT | Rust | newer networks come from Leela data (ODbL terms: check) |
| Lynx, Leorik, Lizard | MIT | C# | would need .NET |

GPL-3.0, not usable: Stockfish, Stockfish.js, Fairy-Stockfish, Leela, Ethereal, Berserk, Weiss, Texel, Maia. AGPL-3.0: Reckless, Viridithas. The Stockfish **networks** are CC0 (<https://github.com/official-stockfish/networks>), but the code that runs them is GPL, so this does not help.

**Recommendation: Chal.** Checked here: it compiles with clang on arm64 to a 120 KB binary, its built-in perft passes (Kiwipete depth 4 = 4,085,603), it searches about 3 to 5 million nodes a second on this Mac, and it is stronger than our top rung at about 7,000 nodes.

Work on our fork (keep it in the repository, pinned to commit `dcf634b00a8dfd9baea1495fa04d679117a98bdc`):

1. The C interface of 2.1 in place of stdin and stdout.
2. Node limit, checked every few nodes; the low rungs need exact limits.
3. MultiPV: search again at the root without the moves already reported, up to 4 lines.
4. A stop flag (`_Atomic`), and a wall clock (`CLOCK_MONOTONIC`) in place of `clock()`, which counts CPU time.
5. State is global: keep one instance, and reset it on `new_game`.
6. Keep a UCI `main` for the calibration harness, built from the same source.
7. Tests: perft, a 100-position "bench" with a fixed node count that must match on iOS, Android and the Mac, and a run under Address Sanitizer.

If Chal fails in review or calibration, use Patricia (commit `a2169f30ed4bb53a1d7ad98b2a105f09ffa2ecb8`) behind the same interface. Nothing else changes.

### 11.5 Chess rules libraries: why not

| Library | Licence | Where it differs from chess.js |
|---|---|---|
| chesskit-swift 0.17.0 <https://github.com/chesskit-app/chesskit-swift> | MIT | other order of draw checks; repetition only when the count is exactly 3; always prints the en passant square |
| chesskit-engine | MIT wrapper | contains Stockfish and Leela, both GPL: **do not add** |
| aperechnev/ChessKit 2.0.0 | MIT | not checked in detail |
| chesslib 1.3.7 (Java) <https://github.com/bhlangonijr/chesslib> | Apache-2.0 | treats knight against knight and knight against bishop as draws; prints the en passant square always |
| kchesslib 1.0.5 (Kotlin) | Apache-2.0 | fork of chesslib, same rules |
| chess-library (C++) <https://github.com/Disservin/chess-library> | MIT | useful in tests; its move order differs |

With a wrong draw rule the app would announce a draw where the server plays on, and `complete` would be refused with 422. The port is about 900 lines per platform and is fully covered by vectors.

chess.js is BSD-2-Clause (© Jeff Hlywa). A port is a derived work: keep its notice in the source file and on the licences screen.

### 11.6 Licences screen in the app

Show: chess.js (BSD-2-Clause), Chal (MIT), fonts Geist, Geist Mono and Instrument Serif (OFL 1.1), Lichess puzzle data (CC0), and every library linked by the native apps. Add one line: "Game reviews are computed on our servers with Stockfish 18." Do not copy the web page's sentence about Stockfish in the browser.

**Open:** the sounds (`public/sounds/*.webm`) and piece images (`public/chess-icons/*.png`) have no known source (`licenses.ts:67-69`, LIC-5). The stores require rights to all content (guideline 5.2.1). Replace them or document them before submission. (critic) Decided on 2026-12-25: new sounds (`ARCHITECTURE.md` R13), the repo's piece images kept (R17); the pieces' origin still has to be written into `licenses.ts`.

---

## 12. Golden vectors

`04-chess-vectors.json`, made from `GC` and chess.js 1.4.0. Move it into both test targets.

| Key | Cases | Check |
|---|---|---|
| `positions` | 12 | canonical FEN, check, start ply, end; `moves` = `[uci, san, fenAfter]` **in order** |
| `replays` | 7 | SAN, FEN and end after every ply: repetition with castling rights, en passant and the pin quirk; fifty moves; mate at 100; a full game |
| `insufficient` | 11 | insufficient material; result when each side runs out of time; material |
| `badFens` | 10 | accepted or not; the text is information only |
| `applyUci` | 8 | the quirks of 9.3 |
| `prng` | 5 | hash, seed, first four values |
| `botPicks` | 11 × 20 | `chooseBotMove` for plies 0–19 on the five weak rungs |
| `allowsMateInOne`, `premoveDests`, `clocks` | 3, 4, 16 | |

Also run: perft from `FX/perft/positions.json` (start depth 4 = 197,281; Kiwipete depth 3 = 97,862), the 14 games in `FX/pgn/rules/` (their `Rc…` tags give the expected end), and every puzzle in `FX/puzzles/` through "prepare" (none may be broken). `botPicks` uses today's rows; make it again when the native ladder is fixed.

Before release, play 200 random bot games on each platform to the end and send them to the development server. Every `complete` must be accepted.

---

## 13. Backend and repository changes

**Required for native play: none.** Bearer tokens already work on these routes (`02`). `complete` does not depend on the engine.

Useful additions:

| Change | File | Why |
|---|---|---|
| Mode `--engine-b <uci binary> --ladder-b <json>`: native ladder against the web ladder | `W/scripts/calibrate-bots.ts` | calibration (4.5) |
| The native table and its measurements | new `GC/bot/ladder-native.json` and `calibration-native.json` | one source for both apps |
| Commit the vector generator and check it in CI | new `packages/game-core/scripts/native-vectors.ts` | a rule change on the web must break native tests |
| Allow `source: "bundled"` for `engine_init` | `packages/analytics/src/events/game.ts:39` (now `r2` or `origin`) | else native events fail the schema |
| Record the engine of a bot game, e.g. `clientEngine: "chal-2.0.0-rc1"` (optional field) | `CT/games.ts`, `W/lib/games/complete-bot-game.server.ts` | support and tuning; the schema is strict, so add it on the server first |
| Native licence list | `W/content/legal/licenses.ts` | same facts on web and app |
| Only if a server fallback is wanted | new `W/app/api/practice/engine-move/route.ts`, `CT/registry/practice.ts`, and a larger engine pool in `apps/analysis-worker` | not recommended |

---

## 14. Build order

1. Rules port with vectors green on both platforms.
2. Engine fork with interface, bench and perft, on a real iPhone and a real Android phone (16 KB pages, `12`).
3. Runner, journal, bot turn with the starting ladder of 4.5.
4. Calibration; freeze the table.
5. Trainer, drills, lessons (rules only, no engine).
6. Practice, hints, offline and resume tests.

## 15. Risks

- **Low rungs.** Weak play from a strong engine plus random moves can feel odd: good moves, then a blunder. The web has the same design. Check by hand at 400 to 1000.
- **Two ladders.** Web and app use different engines, so "Engine 1200" has two styles. Calibrating against the web ladder keeps the strength equal, not the style. Moving the web to the same engine later (as WASM) would also end the GPL notice there.
- **Small upstream.** Chal has one main author. We own the fork; the licence is MIT; the statement about the network's training data is the author's own.
- **Rule drift.** An upgrade of chess.js on the server can change the results. Pin 1.4.0 and check the vectors in CI.
- **Not tested here:** speed on phones, memory on old Android devices, MultiPV in Chal (it does not exist yet), and the starting ladder in 4.5.
