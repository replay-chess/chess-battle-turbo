#!/bin/bash
# Renders the masters and encodes them: ../wav (48 kHz mono 16-bit), ../caf (PCM, iOS), ../ogg (Opus in Ogg, Android).
set -euo pipefail
cd "$(dirname "$0")"
[ -d .venv ] || { python3 -m venv .venv; .venv/bin/pip install -q -r requirements.txt; }
# Homebrew's ffmpeg here is linked to x265 4.3 while 4.4 is installed: point this process at the old library if needed.
if ! ffmpeg -version >/dev/null 2>&1; then export DYLD_LIBRARY_PATH=/opt/homebrew/Cellar/x265/4.3/lib; fi
FF=/opt/homebrew/bin/ffmpeg
rm -rf ../wav ../caf ../ogg; mkdir -p ../wav ../caf ../ogg
.venv/bin/python synth.py ../wav
.venv/bin/python verify.py ../wav
for f in ../wav/*.wav; do n=$(basename "$f" .wav)
  /usr/bin/afconvert -f caff -d LEI16@48000 -c 1 "$f" "../caf/$n.caf"
  $FF -v error -y -i "$f" -map_metadata -1 -c:a libopus -b:a 96k -vbr on -application audio -ac 1 "../ogg/$n.ogg"
done
# Every cue once, in a fixed order, for a quick listen.
.venv/bin/python - <<'PY'
import numpy as np
from measure import read
from synth import write, SR
order = "move-1 move-2 move-3 capture-1 capture-2 capture-3 castle premove illegal check promote game-start notify tenseconds game-end".split()
write("../preview-all.wav", np.concatenate([np.concatenate([read(f"../wav/{n}.wav")[0][:, 0], np.zeros(int(SR * .75))]) for n in order]))
PY
