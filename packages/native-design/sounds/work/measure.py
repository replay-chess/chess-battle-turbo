"""Measurements for short sound effects (48 kHz). No audio is changed here.

Per file: length, onset latency, time to peak, active length (-40 dB), decay to -20 and -40 dB, peak, active RMS,
K-weighted loudness in a 125 ms window (`fast`, close to how the ear integrates a short sound) and in 400 ms
(`mom`, the EBU R128 momentary window), the same `fast` value through a phone-speaker high-pass (`phone`),
spectral centroid, 85 % rolloff, energy above 5 kHz, DC, and the first/last sample level.
"""
import sys, wave, json, glob, os
import numpy as np
from scipy import signal

SR = 48000

def read(path):
    with wave.open(path) as w:
        n, ch, sr, sw = w.getnframes(), w.getnchannels(), w.getframerate(), w.getsampwidth()
        assert sw == 2 and sr == SR, (path, sw, sr)
        x = np.frombuffer(w.readframes(n), "<i2").astype(float) / 32768
    return x.reshape(-1, ch), ch

def db(v): return 20 * np.log10(max(float(v), 1e-9))

def kweight(x):
    # ITU-R BS.1770 pre-filter and RLB filter at 48 kHz.
    b1, a1 = [1.53512485958697, -2.69169618940638, 1.19839281085285], [1, -1.69065929318241, 0.73248077421585]
    b2, a2 = [1.0, -2.0, 1.0], [1, -1.99004745483398, 0.99007225036621]
    return signal.lfilter(b2, a2, signal.lfilter(b1, a1, x))

def win_loud(x, ms):
    n = int(SR * ms / 1000)
    p = np.concatenate([np.zeros(n), x, np.zeros(n)]) ** 2
    c = np.concatenate([[0], np.cumsum(p)])
    return -0.691 + 10 * np.log10(max((c[n:] - c[:-n]).max() / n, 1e-12))

def envelope(x, ms=2.0):
    n = max(1, int(SR * ms / 1000))
    w = np.hanning(n + 2)[1:-1]
    return np.sqrt(np.convolve(x * x, w / w.sum(), "same"))

PHONE = signal.butter(2, [520, 15000], "bandpass", fs=SR, output="sos")

def measure(x):
    m = x.mean(axis=1) if x.ndim == 2 else x
    pk = np.abs(m).max()
    e = envelope(m)
    ip = int(e.argmax())
    on = int(np.argmax(np.abs(m) > pk * 0.01))                # -40 dB of the peak: the first audible sample
    thr = np.where(np.abs(m) > pk * 0.1)[0][0]                # -20 dB
    act = np.where(e > e.max() * 0.01)[0]
    a0, a1 = act[0], act[-1]
    def last(level):
        i = np.where(e > e.max() * 10 ** (level / 20))[0]
        return (i[-1] - ip) / SR * 1000
    seg = m[a0:a1 + 1]
    N = 1 << 16
    S = np.abs(np.fft.rfft(seg * 1.0, N)) ** 2
    f = np.fft.rfftfreq(N, 1 / SR)
    cs = np.cumsum(S) / S.sum()
    k = kweight(np.concatenate([m, np.zeros(SR // 2)]))
    ph = kweight(signal.sosfilt(PHONE, np.concatenate([m, np.zeros(SR // 2)])))
    return dict(len=len(m) / SR * 1000, onset=on / SR * 1000, t20=thr / SR * 1000, tpk=ip / SR * 1000,
                active=(a1 - a0) / SR * 1000, d20=last(-20), d40=last(-40), d60=last(-60), peak=db(pk),
                rms=db(np.sqrt((seg ** 2).mean())), fast=win_loud(k, 125), mom=win_loud(k, 400),
                phone=win_loud(ph, 125), cent=float((f * S).sum() / S.sum()),
                roll=float(f[np.searchsorted(cs, .85)]), hi=10 * np.log10(S[f > 5000].sum() / S.sum() + 1e-12),
                dc=db(abs(m.mean())), first=db(abs(m[0])), last=db(np.abs(m[-4:]).max()))

COLS = [("len", "%6.0f"), ("onset", "%6.2f"), ("t20", "%6.2f"), ("tpk", "%6.1f"), ("active", "%7.0f"), ("d20", "%6.0f"),
        ("d40", "%6.0f"), ("d60", "%6.0f"), ("peak", "%7.2f"), ("rms", "%7.1f"), ("fast", "%7.1f"), ("mom", "%7.1f"), ("phone", "%7.1f"),
        ("cent", "%7.0f"), ("roll", "%7.0f"), ("hi", "%7.1f"), ("dc", "%7.0f"), ("first", "%7.0f"), ("last", "%7.0f")]

def table(paths):
    rows = {}
    print("%-12s" % "file" + " ".join("%*s" % (len(f % 0), c) for c, f in COLS))
    for p in paths:
        x, ch = read(p)
        r = rows[os.path.basename(p)[:-4]] = measure(x)
        print("%-12s" % os.path.basename(p)[:-4] + " ".join(f % r[c] for c, f in COLS))
    return rows

if __name__ == "__main__":
    paths = [q for a in sys.argv[1:] for q in (sorted(glob.glob(a + "/*.wav")) if os.path.isdir(a) else [a])]
    table(paths)
