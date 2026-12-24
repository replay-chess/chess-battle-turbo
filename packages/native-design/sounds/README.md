# Sounds

Eleven cues in fifteen files. The list with the use of each cue is `sounds.json`.

**Origin.** Original work made for ReplayChess, synthesised from scratch by `work/synth.py` (a model of a felted wooden piece
on a wooden board, and of a soft mallet on a wooden bar). No samples and no recordings, and no third-party licence applies.

| Cue | Files |
|---|---|
| move | `move-1`, `move-2`, `move-3` (played in turn) |
| capture | `capture-1`, `capture-2`, `capture-3` (played in turn) |
| castle, check, promote, premove, illegal | `castle`, `check`, `promote`, `premove`, `illegal` |
| game start, game end | `game-start`, `game-end` |
| notify | `notify` |
| ten seconds left | `tenseconds` |

| Folder | What | Goes to |
|---|---|---|
| `caf/` | 48 kHz mono 16-bit PCM | iOS `Resources/Sounds/move-1.caf` |
| `ogg/` | Opus in Ogg, mono | Android `res/raw/move_1.ogg` (resource names need underscores) |
| `wav/` | masters, 48 kHz mono 16-bit | nowhere |
| `work/` | the generator, its checks and `export.sh` | nowhere |

## How to play them

Ambient audio: respect the silent switch and mix with the player's music. One cue per move, priority
check > promote > castle > capture > move. The opponent's moves play at gain 0.7. Load all files when a board screen opens
(iOS: `AVAudioPlayer` with `prepareToPlay`, or an `AVAudioEngine`; Android: `SoundPool`).

## How to rebuild them

`work/export.sh` (macOS; needs `afconvert`, ffmpeg with libopus, and numpy, scipy and matplotlib from `requirements.txt`),
then `pnpm --filter @repo/native-design build`. The masters are the same byte for byte on every run.
