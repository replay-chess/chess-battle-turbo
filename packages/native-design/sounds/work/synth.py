"""ReplayChess sound set: synthesised from scratch with numpy. No samples, no recordings, nothing derived from files.

Two physical models, one room:
  board()  a felted wooden piece set down on a solid board. The board is an orthotropic wooden plate: its modes are
           computed from the plate equation, and WHERE the piece lands decides how strongly each mode sounds, so the
           variations differ the way two squares of a real board differ. The felt is the contact pulse (soft felt =
           long pulse = dull). A short filtered noise burst is the felt touching the lacquer.
  bar()    a soft mallet on a wooden bar (marimba-like: overtones near 1 : 4 : 9.4, short decay), used by the UI
           cues, all in D major (pentatonic: D E F# A). The board's lowest mode sits near A3, the dominant, so knocks and tones agree.
Run:  ./export.sh   (creates .venv, renders ../wav, checks it, encodes ../caf and ../ogg; deterministic: fixed seeds)
"""
import sys, os, wave
import numpy as np
from scipy import signal

SR = 48000
CEILING_DB = -3.3                     # sample peak limit of the masters (spec: at most -3 dBFS)
NOTE = {n: 440 * 2 ** (s / 12) for n, s in dict(D4=-7, Fs4=-3, A4=0, D5=5, E5=7, Fs5=9, A5=12, B5=14, D6=17).items()}

lin = lambda d: 10 ** (d / 20)
buf = lambda ms: np.zeros(int(SR * ms / 1000))

def mix(dst, src, at_ms, gain=1.0):
    i = int(round(SR * at_ms / 1000))
    n = min(len(src), len(dst) - i)
    if n > 0:
        dst[i:i + n] += gain * src[:n]
    return dst

def pulse(ms, p=1.5):
    """Contact force of felt: a smooth, slightly front-loaded bump, unit area."""
    n = max(3, int(SR * ms / 1000))
    t = (np.arange(n) + 0.5) / n
    f = np.sin(np.pi * t ** 0.85) ** p
    return f / f.sum()

def plate_modes(f11=220.0, side=0.46, dx=8400.0, dy=670.0, dxy=1600.0, fmax=4200.0):
    """(f, m, n) of a simply supported orthotropic plate, scaled so that the lowest mode is f11."""
    k = lambda m, n: np.sqrt(dx * m ** 4 + 2 * dxy * m * m * n * n + dy * n ** 4)
    c = f11 / k(1, 1)
    return sorted((c * k(m, n), m, n) for m in range(1, 10) for n in range(1, 14) if c * k(m, n) < fmax)

def board(ms, rng, x=0.37, y=0.42, felt=1.00, f11=220.0, loss=0.042, c0=78.0, tilt=0.6, weight=0.35, weight_hz=110.0, weight_decay=52.0,
          piece=((520, .55), (790, .50), (1240, .30), (1960, .16), (2900, .07)), piece_gain=1.5, noise_db=-15.0,
          noise_band=(700, 3000), noise_ms=3.5, pitch=1.0):
    """One contact. x, y: landing point (0..1). felt: contact time in ms. Returns `ms` of dry sound."""
    n = int(SR * ms / 1000)
    t = np.arange(n) / SR
    out = np.zeros(n)
    for f, m, k in plate_modes(f11 * pitch):
        f *= 1 + rng.normal(0, 0.006)
        a = np.sin(m * np.pi * x) * np.sin(k * np.pi * y)
        a *= 1.0 if (m % 2 and k % 2) else 0.5                    # even modes radiate less
        a *= (f / f11) ** tilt                                      # radiated pressure rises with frequency
        out += a * np.exp(-t * (np.pi * f * loss + c0)) * np.sin(2 * np.pi * f * t)
    # The whole board and table giving way a little: weight, felt more than heard.
    out += weight * np.exp(-t * weight_decay) * np.sin(2 * np.pi * weight_hz * pitch * t)
    # The piece's own body (turned wood with a weighted base), short.
    for f, a in piece:
        f *= pitch * (1 + rng.normal(0, 0.012))
        out += piece_gain * a * np.exp(-t * (np.pi * f * 0.055 + 60)) * np.sin(2 * np.pi * f * t + rng.uniform(-.4, .4))
    out = np.convolve(out, pulse(felt))[:n]
    ref = np.abs(out).max()
    nz = signal.sosfilt(signal.butter(2, noise_band, "bandpass", fs=SR, output="sos"), rng.normal(0, 1, n))
    nz *= (1 - np.exp(-t / 0.0004)) * np.exp(-t / (noise_ms / 1000))
    return out / ref + nz / np.abs(nz).max() * lin(noise_db)

def bar(f0, ms, rng, tau=0.090, mallet=1.7, o4=0.11, o9=0.025, thud=0.22):
    """One struck wooden bar. The ring has the level 1 whatever the note, so a phrase keeps its written dynamics."""
    n = int(SR * ms / 1000)
    t = np.arange(n) / SR
    out = np.zeros(n)
    for r, a, k in ((1.0, 1.0, 1.0), (3.98, o4, 0.26), (9.35, o9, 0.10)):
        f = f0 * r * (1 + rng.normal(0, 0.0008))
        # Two-stage decay: the bar gives most of its energy at once, the air under it holds a little longer.
        out += a * (0.86 * np.exp(-t / (tau * k)) + 0.14 * np.exp(-t / (tau * k * 1.8))) * np.sin(2 * np.pi * f * t)
    a = int(SR * mallet / 1000)                                    # the yarn mallet yields: no click on the tone itself
    out[:a] *= 0.5 - 0.5 * np.cos(np.pi * np.arange(a) / a)
    return out + thud * board(ms, rng, felt=1.5, noise_db=-18, piece_gain=.9, weight=.2)

def room(x, amount_db=0.0, seed=7):
    """Sixteen dull early reflections between 4 and 56 ms, each quieter: a close microphone in a dry, small studio."""
    rng = np.random.default_rng(seed)
    lp = signal.lfilter(*signal.butter(1, 2200, fs=SR), x)
    out = x.copy()
    for k in range(16):
        at = 4 + 52 * ((k + rng.uniform(0, .8)) / 16) ** 1.25
        mix(out, lp, at, rng.choice((-1, 1), p=(.35, .65)) * lin(amount_db - 17 - at * 0.50))
    return out

def kweight(x):
    b1, a1 = [1.53512485958697, -2.69169618940638, 1.19839281085285], [1, -1.69065929318241, 0.73248077421585]
    b2, a2 = [1.0, -2.0, 1.0], [1, -1.99004745483398, 0.99007225036621]
    return signal.lfilter(b2, a2, signal.lfilter(b1, a1, x))

def loud(x, ms=125):
    n = int(SR * ms / 1000)
    k = kweight(np.concatenate([np.zeros(n), x, np.zeros(SR // 2)])) ** 2
    c = np.concatenate([[0], np.cumsum(k)])
    return -0.691 + 10 * np.log10((c[n:] - c[:-n]).max() / n)

def master(x, target, fade_ms):
    """High-pass, fades, loudness to `target` (K-weighted, 125 ms window), then a soft ceiling. Ends on zero."""
    x = signal.sosfilt(signal.butter(2, 55, "highpass", fs=SR, output="sos"), x)
    a, z = int(SR * 0.00025), int(SR * fade_ms / 1000)
    x[:a] *= 0.5 - 0.5 * np.cos(np.pi * np.arange(a) / a)
    x[-z:] *= 0.5 + 0.5 * np.cos(np.pi * np.arange(1, z + 1) / z)
    c = lin(CEILING_DB)
    g, y = 1.0, x
    for _ in range(12):                                            # the ceiling costs a little loudness: iterate
        y = x * g
        knee = 0.6 * c
        over = np.abs(y) > knee
        y = np.where(over, np.sign(y) * (knee + (c - knee) * np.tanh((np.abs(y) - knee) / (c - knee))), y)
        g *= lin(target - loud(y))
    limited = np.abs(x * g).max() / np.abs(y).max()
    y = y - y.mean() * np.hanning(len(y)) / np.hanning(len(y)).mean()
    return y, 20 * np.log10(limited)

# ---------------------------------------------------------------------------------------------------------- the cues
def move(v):
    rng = np.random.default_rng(100 + v)
    x, y, felt, p, micro, mdb = ((.37, .42, 1.00, 1.0, 21, -15), (.33, .37, .97, .982, 27, -17), (.29, .46, 1.05, 1.02, 17, -16))[v - 1]
    s = buf(150)
    mix(s, board(150, rng, x, y, felt, pitch=p), 0)
    mix(s, board(100, rng, x + .02, y, felt * 1.2, pitch=p * 1.02, weight=.1), micro, lin(mdb))    # it settles
    return room(s, seed=10 + v), 30

def capture(v):
    rng = np.random.default_rng(200 + v)
    x, y, gap, p = ((.38, .41, 33, .965), (.33, .45, 37, .95), (.30, .38, 30, .98))[v - 1]
    s = buf(250)
    # Wood meets wood: harder and lighter than felt, still rounded.
    mix(s, board(120, rng, x, y, .55, weight=.05, tilt=.9, c0=140, noise_db=-13, noise_band=(1000, 4500), noise_ms=3, piece_gain=3.0), 0, .8)
    mix(s, board(190, rng, x, y, 1.02, pitch=p, weight=.5, c0=66), gap)
    mix(s, board(100, rng, x + .03, y, 1.4, pitch=p * 1.02, weight=.1), gap + 24, lin(-15))
    return room(s, seed=20 + v), 40

def castle():
    rng = np.random.default_rng(300)
    s = buf(330)
    mix(s, board(170, rng, .40, .38, 1.10, pitch=.96, weight=.45), 0, .85)
    mix(s, board(170, rng, .27, .45, .98, pitch=1.05), 118)
    mix(s, board(90, rng, .30, .45, 1.4, pitch=1.06, weight=.1), 141, lin(-16))
    return room(s, seed=30), 40

def premove():
    rng = np.random.default_rng(400)
    s = buf(110)
    mix(s, board(110, rng, .24, .30, 1.0, pitch=1.18, weight=.08, c0=150, noise_db=-13), 0)
    return room(s, -3, seed=40), 25

def illegal():
    rng = np.random.default_rng(500)
    s = buf(210)
    dull = dict(tilt=.35, loss=.06, noise_db=-28, noise_band=(300, 1200))
    mix(s, board(170, rng, .48, .47, 1.9, f11=205, c0=80, weight=.35, weight_hz=102, piece=((430, 1.1), (610, .9)), **dull), 0)
    mix(s, board(120, rng, .45, .47, 2.1, f11=196, c0=90, weight=.2, weight_hz=98, piece=((405, 1.1), (580, .8)), **dull), 82, lin(-9))
    return room(s, seed=50), 40

def tones(ms, seed, notes, knock=None):
    rng = np.random.default_rng(seed)
    s = buf(ms)
    if knock is not None:
        mix(s, board(170, rng, .37, .42), 0, knock)
    for at, name, g, tau in notes:
        mix(s, bar(NOTE[name], ms - at, rng, tau=tau), at, g)
    return room(s)

check = lambda: (tones(560, 600, [(42, "E5", .34, .080), (88, "A5", .32, .085)], knock=1.0), 120)
promote = lambda: (tones(760, 700, [(72, "D5", .34, .070), (144, "Fs5", .34, .070), (216, "A5", .34, .075), (288, "D6", .32, .085)], knock=1.0), 140)
notify = lambda: (tones(620, 800, [(0, "A5", .9, .085), (135, "Fs5", 1.0, .100)]), 140)
game_start = lambda: (tones(760, 900, [(0, "A4", .9, .095), (150, "D5", 1.0, .115)]), 150)
game_end = lambda: (tones(860, 1000, [(0, "D5", .8, .095), (170, "A4", .95, .125), (178, "D4", .6, .140)]), 160)
tenseconds = lambda: (tones(640, 1100, [(0, "A5", .9, .032), (150, "E5", .85, .034), (300, "A5", .9, .032), (450, "E5", .85, .034)]), 90)

REF = -23.5                            # loudness of `move`; the other targets are relative to it
CUES = {
    **{f"move-{v}": (lambda v=v: move(v), 0.0) for v in (1, 2, 3)},
    **{f"capture-{v}": (lambda v=v: capture(v), 1.3) for v in (1, 2, 3)},
    "castle": (castle, 0.3), "check": (check, 0.5), "promote": (promote, -0.5), "premove": (premove, -5.0),
    "illegal": (illegal, -0.5), "game-start": (game_start, -0.5), "game-end": (game_end, 0.0), "notify": (notify, -1.0),
    "tenseconds": (tenseconds, 0.0),
}

def write(path, y):
    q = np.round(np.clip(y, -1, 1) * 32767).astype("<i2")
    with wave.open(path, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR); w.writeframes(q.tobytes())

if __name__ == "__main__":
    out = sys.argv[1]
    os.makedirs(out, exist_ok=True)
    for name, (fn, rel) in CUES.items():
        x, fade = fn()
        y, lim = master(x, REF + rel, fade)
        write(f"{out}/{name}.wav", y)
        print(f"{name:11s} target {REF + rel:6.1f}  limiting {lim:4.1f} dB")
