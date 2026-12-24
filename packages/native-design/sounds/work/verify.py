"""Hard checks on a folder of masters, plus how far the variations are apart.  verify.py DIR"""
import sys, itertools, wave, glob, os
import numpy as np
from scipy import signal
from measure import read, measure, SR, kweight, win_loud, db
d = sys.argv[1]; bad = []
def ck(c, msg):
    if not c: bad.append(msg)
for p in sorted(glob.glob(d + "/*.wav")):
    n = os.path.basename(p)[:-4]
    with wave.open(p) as w: ck((w.getframerate(), w.getnchannels(), w.getsampwidth()) == (48000, 1, 2), n + " format")
    x = read(p)[0][:, 0]; m = measure(x)
    tp = db(np.abs(signal.resample_poly(np.concatenate([np.zeros(64), x, np.zeros(64)]), 8, 1)).max())
    ck(m["peak"] <= -3 and tp <= -3, f"{n} peak {m['peak']:.2f} true {tp:.2f}")
    ck(m["t20"] < 5 and m["onset"] < 5, n + " latency"); ck(m["dc"] < -70, n + " dc")
    ck(x[0] == 0 and x[-1] == 0, n + " ends"); ck(np.abs(np.diff(x[-240:])).max() < 2e-3, n + " end click")
    ck((90 <= m["len"] <= 160 and 90 <= m["d60"] + m["tpk"] <= 160) if n.startswith("move") else m["len"] < 900, n + " length")
    print(f"{n:11s} true peak {tp:6.2f} dBTP")
def bands(x):
    f = np.fft.rfftfreq(1 << 15, 1 / SR); S = np.abs(np.fft.rfft(x, 1 << 15)) ** 2
    c = 1000 * 2 ** (np.arange(-9, 7) / 3)
    return np.array([10 * np.log10(S[(f >= k / 2 ** (1 / 6)) & (f < k * 2 ** (1 / 6))].sum() + 1e-12) for k in c])
for g in ("move", "capture"):
    for a, b in itertools.combinations((1, 2, 3), 2):
        A, B = (bands(read(f"{d}/{g}-{v}.wav")[0][:, 0]) for v in (a, b))
        print(f"{g} {a}/{b}: third-octave difference rms {np.sqrt(((A - B) ** 2).mean()):.1f} dB (125 Hz to 4 kHz)")
print("FAILED:" if bad else "all checks pass", *bad, sep="\n  " if bad else " ")
sys.exit(bool(bad))
