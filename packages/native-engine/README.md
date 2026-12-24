# native-engine

The chess engine of the iOS and Android apps: a fork of [Chal](https://github.com/namanthanki/chal) (MIT, C) behind a
small C interface, with a strength ladder for bot games. Licence in `LICENSE`, changes to upstream in `NOTICE`; both
apps show them on their licences screen. No Stockfish and no GPL code is in here.

| Path | What |
|---|---|
| `engine/include/rc_engine.h` | the interface (docs/native/analysis/04-chess-engine-logic.md, 2.1) |
| `engine/include/rc_engine_diag.h` | version, nodes of the last search, perft, bench |
| `engine/rc_engine.c` | the only file to compile; it includes `chal.h` and the network `chal_net.h` |
| `uci/main.c` | `rc-uci`, a UCI program for calibration and debugging; not part of the apps |
| `test/engine_test.c` | unit, thread and fuzz tests |
| `ladder/ladder-native.json` | the bot rungs, for both apps |
| `ladder/calibration-native.json` | the games behind them |
| `calibration/` | the scripts that make that file, and `check.ts` |

## Build and test

```sh
make                 # build/rc-uci
make test            # unit tests
make fuzz            # 2,000 positions from random games, edited FENs, random boards
make sanitize        # the same under Address, UB and Thread Sanitizer
make bench           # the signature: the same number on every platform
make android         # the three ABIs; scripts/android.sh <serial> also runs the tests on a device
swift test           # the Swift module on macOS
../../apps/web/node_modules/.bin/tsx calibration/check.ts     # against chess.js and the web's move choice
```

## Use

- One `rc_engine` per app. A search blocks: call it on a background thread. It needs less than 128 KB of stack.
- Give the start FEN and **all** moves, never the current FEN: repetitions are counted from the list.
- `rc_engine_new_game` clears the hash. Call it before the first search of another game.
- A search ends at the node limit, at `movetime_ms`, at a stop, or when a mate is proven. It returns 1 to `multipv`
  lines, best first, all from the last finished depth. Fewer lines come back when the position has fewer legal moves or
  the search ended very early.
- `rc_engine_stop` works from any thread. It acts on the search that is running **now** and does nothing otherwise, so
  a stop sent just before a search starts is lost. A host that must be sure repeats it until the search returns.
- Engines are independent. A host can give up one that does not answer and make a new one; free the old one only after
  its search has returned.
- Scores are from the side to move, on the scale of the web's Stockfish, so `maxLossCp`, the draw rule and the hint
  texts keep their meaning. Do not scale them again.
- The same search with the same node limit gives the same lines on every device. With `movetime_ms` it does not.

### iOS

`Package.swift` offers the product `CRCEngine` (`import CRCEngine`). ReplayKit may depend on it by path:

```swift
.package(path: "../../../../packages/native-engine")
```

or keep its own C target `CRCEngine` whose folder is a link to `engine/`, as it does today. Both compile the same files.
Never use both at once: the target names collide.

### Android

In the `CMakeLists.txt` of the module that has the JNI file:

```cmake
add_subdirectory(<path to>/packages/native-engine rc_engine)
target_link_libraries(rcengine PRIVATE rc_engine)
```

The library brings its include folder, libm and the flag for 16 KB pages. In a debug build it is still optimised.

## Strength

`ladder-native.json` has the row shape of the web's `packages/game-core/src/bot/strength.ts` without its Stockfish
options: search `nodes` with `multiPv` lines, then choose with `chooseBotMove`. Every rung is meant to score 50 % against
the web rung of the same number.

**State on 25 December 2026: every rung is `measured`.** Final games against the web's rung of the same number: 1,000
each from 400 to 1200, then 300, 240, 160, 120 and 100. All ten end within 41 Elo of the web's; the 95 % intervals grow
from about ±20 (up to 1200) to ±65 (2200). The numbers, and the games between neighbouring rungs, are in
`calibration-native.json`. Neighbouring rungs are 170 to 337 Elo apart in games between bots, not exactly 200.

To repeat it (about 85 minutes with 2 workers, 25 with 10 on a free 14-core Mac), from this folder:

```sh
make && T=../../apps/web/node_modules/.bin/tsx && $T calibration/calibrate.ts verify --out <dir> && $T calibration/calibrate.ts report --write --out <dir>
```

A rung that ends more than 75 Elo off needs a sweep (below) and then `verify --elo <rung>` again.

The rungs from 1800 up have a small `weaken` block with `randomPct` 0. Without it the engine would play the same game
every time, because a node-limited search has no randomness.

The table is valid for one engine version only (`engine` in the file, `rc_engine_version()` in the code). A change that
alters the search needs, in this order: a new version string, a new bench signature in `rc_engine_diag.h`, and a new
calibration. The tests fail when the signature is wrong, `check.ts` when the versions differ.

```sh
make
T="../../apps/web/node_modules/.bin/tsx calibration"
$T/scale.ts --out <dir>/scale.json                                             # centipawn factor, goal 1.0
$T/calibrate.ts sweep  --out <dir> --elo 800 --knob randomPct --values 0.2,0.3 # find the value for 50 %
$T/calibrate.ts verify --out <dir>                                             # final games
$T/calibrate.ts report --out <dir> --write                                     # ladder/calibration-native.json
```

`<dir>` is outside the repository. The opponent is the web's own Stockfish.js from `node_modules`, run as a separate
process. Run it on a development machine, never on the Oracle servers. Set `--workers` (10 by default) to
what the machine has free: each one runs two Node processes, a Stockfish and `rc-uci`.
