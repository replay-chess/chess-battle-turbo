# Store pictures

Turns raw screenshots of the ReplayChess apps into the pictures for App Store Connect and the Play Console, and refuses to when something is wrong with them. The content plan is `docs/native/store/screenshots.md`; this tool is its implementation.

```bash
cd scripts/native/store-shots
BUILD=~/.config/replay-chess/build/native

./store-shots build --platform ios     --in $BUILD/shots/store/ios     --out $BUILD/store-shots/final/ios
./store-shots build --platform android --in $BUILD/shots/store/android --out $BUILD/store-shots/final/android
```

`build` checks the raw shots, draws the pictures, checks the result and writes a `contact-sheet.png`. If a raw shot fails, nothing is built. Exit code: 0 good, 1 a check failed, 2 wrong use. A whole platform takes one to three minutes and stays around half a core.

| Command | What it does |
|---|---|
| `check --platform ios --in <raws> --out <finished>` | the same checks without building; with both folders it also notices a raw shot that changed after the build |
| `list --platform ios [--device iphone-large]` | every raw file that is needed, tab-separated: file, size, appearance, route |
| `sheet --out sheet.png --ios <finished> --android <finished>` | one contact sheet for both stores, with the first three as small as the stores show them |
| `build … --device iphone-large` | one device only (or `feature`), for design work |
| `standins --platform ios --out <folder>` | raw-shaped stand-ins from the web captures and the design boards. `build` and `check` fail on them unless you add `--allow-standins` |
| `test` | the tests of the tool |

`FAIL` stops the upload. `look` needs a person: for example the word "free" is wrong as an offer and right in "Missed free pieces".

## What comes out

| Folder | Size | Pictures | Look |
|---|---|---|---|
| `ios/iphone-large` | 1320 × 2868 | 8 | headline, 3D object, own device frame |
| `ios/iphone-medium` | 1206 × 2622 | 8 | the same |
| `ios/ipad-13` | 2064 × 2752 | 7 (no 8) | the same, headline on two lines |
| `android/phone` | 1080 × 1920 | 8 | the same without a device frame: Google asks for that |
| `android/tablet-7` | 1080 × 1920 | 7 | the app's screen alone: Google asks for no added text on tablets |
| `android/tablet-10` | 2560 × 1440 | 7 | the same, landscape |
| `android/feature-graphic.png` | 1024 × 500 | 1 | knight, tipping king, the name |

All are 24-bit PNG in sRGB without alpha. Limits: 8 MB (Google), 10 MB (our own for Apple, which names none). `android/alt-text.txt` has the alt texts for the Play Console.

## The raw shots that are needed

45 files: `<folder>/<device>/<file>`. Scenario for all of them: **`screenshots`** from `packages/native-fixtures`.

| File | Route | Appearance | What must be on it |
|---|---|---|---|
| `1-review-raw.png` | `/review/cmuiis3aktoq8d299j90i4r67` | light | accuracy of both, the graph with its drop, key moments |
| `2-moment-raw.png` | `/review/cmuiis3aktoq8d299j90i4r67?m=1` | light | the board at the moment, the played move with its badge, the better move |
| `3-coach-raw.png` | `/review/cmuiis3aktoq8d299j90i4r67/coach` | **dark** | "Why was 19.Qd2 a miss?" and the whole answer. The thread has later messages: scroll up to this one |
| `4-bank-raw.png` | `/train/bank` | light | the four cards that are due |
| `5-weakness-raw.png` | `/train/weakness` | light | the largest pattern and its button |
| `6-home-raw.png` | `/home` | **dark** | the plan for today |
| `7-game-raw.png` | `/game/cmtbait8rmurmdru1jnnrkb5e` (socket script `live-middlegame`) | light | both clocks, the whole board, no dialog |
| `8-opening-raw.png` | `/openings/italian-game` | **dark** | board, main moves. Phones only |

| Device folder | Taken with | Size | Numbers |
|---|---|---|---|
| `iphone-large` | iPhone 17 Pro Max simulator (`--size large`) | 1320 × 2868 | 1 to 8 |
| `iphone-medium` | iPhone 17 Pro simulator (`--size phone`) | 1206 × 2622 | 1 to 8 |
| `ipad-13` | iPad Pro 13" simulator, portrait, full screen (`--size ipad`) | 2064 × 2752 | 1 to 7 |
| `phone` | emulator, `wm size 1080x1920`, `wm density 420` | 1080 × 1920 | 1 to 8 |
| `tablet-7` | emulator, `wm size 1080x1920`, `wm density 288` | 1080 × 1920 | 1 to 7 |
| `tablet-10` | emulator, `wm size 2560x1440`, `wm density 320` | 2560 × 1440 | 1 to 7 |

The status bar shows **9:41**, full signal, full Wi-Fi, a full battery without colour and no notifications, on both platforms. Pictures with a device are cut at the lower edge: the top 92 % of an iPhone screen, 96 % of an iPad screen and 86 % of an Android phone screen can be seen. The board and what the table names must be inside that part.

### Taking them

These loops follow the two capture scripts but **have not been run yet**; the screens were still being built.

```bash
# iOS, from the repository root
RAW=~/.config/replay-chess/build/native/shots/store/ios
for pair in iphone-large:large iphone-medium:phone ipad-13:ipad; do
  scripts/native/store-shots/store-shots list --platform ios --device ${pair%%:*} |
  while IFS=$'\t' read -r file size look route; do
    apps/ios/scripts/screenshot.sh --size ${pair##*:} --fixtures screenshots --route "$route" --wait 4 \
      --out "$RAW/$file" $([ "$look" = dark ] && echo --dark) </dev/null
  done
done
```

```bash
# Android: one emulator with the debug build installed, ANDROID_SERIAL set. Once per device folder.
RAW=~/.config/replay-chess/build/native/shots/store/android
device=phone; adb shell wm size 1080x1920; adb shell wm density 420      # the other two: see the table above
adb shell settings put global sysui_demo_allowed 1
demo() { adb shell am broadcast -a com.android.systemui.demo -e command "$@" >/dev/null; }
demo enter; demo clock -e hhmm 0941; demo battery -e level 100 -e plugged false; demo notifications -e visible false
demo network -e wifi show -e level 4 -e fully true; demo network -e mobile show -e datatype none -e level 4 -e fully true
scripts/native/store-shots/store-shots list --platform android --device $device |
while IFS=$'\t' read -r file size look route; do
  adb shell cmd uimode night $([ "$look" = dark ] && echo yes || echo no) </dev/null >/dev/null
  adb shell am start -S -n tech.playchess.app/tech.playchess.replaychess.MainActivity --es rc_fixtures screenshots --es rc_route "'$route'" </dev/null
  sleep 6; apps/android/scripts/screenshot.sh "$RAW/$file" </dev/null
done
demo exit; adb shell wm size reset; adb shell wm density reset; adb shell cmd uimode night no    # leave the emulator as it was
```

iPad: set Multitasking & Gestures to Full Screen Apps, otherwise the app runs in a window (its name in the status bar, a handle in the corner). The iPad also shows the date and "AM", while the fixture's home page is from Thursday 24 December, 18:30, and says "Good evening". For picture 6 the two have to agree.

## What the check knows, and what it does not

- **Raw shots:** all there, exact size, not enlarged (how sudden the edges of letters and pieces are), right appearance, 9:41, full signal, Wi-Fi and battery, nothing beside the clock, not empty, no file twice, the right screen for its number with its key content in the visible part, and no words of a debug build, test user, web address, price, other chess site, living player or error.
- **Finished pictures:** all there, exact size, PNG, 8-bit sRGB with profile, no alpha, file size, headline and small line readable (read back with the text recognition of macOS), all added text inside the margins, clear of the 3D object, Google's 20 % for text, no enlarged part, not edited after the build, not older than the raw shot.
- **A person still has to look at:** whether the board and the main button are cut in an ugly place at the lower edge, whether the numbers agree from picture to picture, whether the coach's answer is right for the position, spelling inside the app's screens, and the store's own preview.

Text recognition needs a Mac with Xcode. The first run after a restart takes about a minute to load it.

## Design

One rank of a chessboard: the grounds go dark, ivory, dark, ivory. Every picture has a headline in Instrument Serif at the left, and one 3D object that stands on the top edge of the device: an ivory object on dark, a near-black one on ivory, brass as the only colour. The object says what the headline says (the king tips over, mistakes lie in a drawer, the lens finds one pawn among three). The device is our own drawing: no island, no logo, no store badge. The feature graphic is brass, because Google advises against white, black and dark grey.

Layout is in `src/template.ts`, texts, sizes and colours in `src/spec.ts`. The 3D objects are in `art/`; their renders are not in git but in `build/native/store-shots/art`. `art/render.sh` makes them again (Blender, through the farm).

**Where this differs from `docs/native/store/screenshots.md`:** serif headlines on coloured grounds instead of Geist on the page colour; 9:41 on Android too, not 10:00; the small line of picture 7 is "Online games need Coaching", because no picture may say "free"; the store game turns on 19.Qd2, not on a rook move in move 24, so the alt texts of 3 and 5 are changed. `alt-text.txt` is the text to paste.
