"""Contact sheet: waveform, envelope in dB and spectrogram per file.  look.py OUT.png a.wav b.wav ..."""
import sys, os
import numpy as np
import matplotlib; matplotlib.use("Agg")
import matplotlib.pyplot as plt
from scipy import signal
from measure import read, envelope, SR
out, paths = sys.argv[1], sys.argv[2:]
n = len(paths)
fig, ax = plt.subplots(3, n, figsize=(3.1 * n, 7), squeeze=False)
for i, p in enumerate(paths):
    x = read(p)[0].mean(axis=1); t = np.arange(len(x)) / SR * 1000
    ax[0, i].plot(t, x, lw=.6, color="#333"); ax[0, i].set_ylim(-.75, .75); ax[0, i].set_title(os.path.basename(p)[:-4], fontsize=10)
    ax[1, i].plot(t, 20 * np.log10(envelope(x) + 1e-6), lw=.9, color="#8a4b14"); ax[1, i].set_ylim(-90, 0); ax[1, i].grid(alpha=.3)
    f, tt, S = signal.spectrogram(np.concatenate([np.zeros(256), x, np.zeros(512)]), SR, "hann", 1024, 1024 - 48, 4096, mode="magnitude")
    d = 20 * np.log10(S + 1e-9)
    ax[2, i].pcolormesh((tt * 1000 - 256 / 48)[::2], f[1:], d[1:, ::2], vmin=d.max() - 75, vmax=d.max(), cmap="magma", shading="auto", rasterized=True)
    ax[2, i].set_yscale("log"); ax[2, i].set_ylim(80, 16000); ax[2, i].set_yticks([100, 200, 500, 1000, 2000, 5000, 10000], ["100", "200", "500", "1k", "2k", "5k", "10k"], fontsize=7)
    for r in range(3): ax[r, i].set_xlim(-5, t[-1]); ax[r, i].tick_params(labelsize=7)
fig.tight_layout(); fig.savefig(out, dpi=85)
