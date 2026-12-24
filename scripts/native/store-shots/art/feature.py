"""The scene of the Google Play feature graphic: a knight and a falling king on one rank of a board, room for the name between
them. Same kit, light and camera as every other object, but a wide frame.

    ~/.config/replay-chess/build/native/art/blend feature.py [big|final]   -> feature_scene.png, 2048 x 1000 with alpha"""
import os, sys
sys.path.insert(0, os.path.expanduser('~/.config/replay-chess/build/native/art'))
import kit
from kit import *

OUT = os.environ.get('STORE_ART_OUT') or os.path.expanduser('~/.config/replay-chess/build/native/store-shots/art')
os.makedirs(OUT, exist_ok=True); W, H = 2048, 1000


def build(P):
    s = 1.55; k = king(P['hero'], P['second'], 20); a = 24; r = math.radians(a)
    tip = group('tip', [place(k, (1.16 - 1.16 * math.cos(r), 0, 1.16 * math.sin(r)), (0, a, 0))])
    n = place(knight(P['second']), rot=(0, 0, -30))
    return group('g', [place(tile(P, 9, 2, s, .5, first='hero'), (0, 0, -.5)), place(n, (-2 * s, -.1, 0), scale=.96), place(tip, (1.95 * s, -.1, 0), scale=.80)])


scene('light'); P = palette('light'); root = group('root', [build(P)])
cam = bpy.context.scene.camera; units = 8 * 1.55                       # eight squares fill the width
root.scale = (14 * 36 / cam.data.lens / units,) * 3; rig('light')
final = 'final' in args() or 'big' in args(); res = W if final else W // 2
sc = bpy.context.scene; sc.cycles.samples = 160 if final else 64; sc.cycles.adaptive_threshold = .012 if final else .03
cam.data.shift_y = .02
a = tonemap(kit._exr(os.path.join(kit.CACHE, f'_feature{os.getpid()}.exr'), res))
rows = np.where(a[..., 3].max(1) > .02)[0]; print('rows', rows.min() / res, rows.max() / res)
h = H * res // W; bottom = int(rows.max() - .012 * res); a = a[bottom - h:bottom]      # the board runs out of the picture below
kit.save_png(a, os.path.join(OUT, 'feature_scene.png')); print('feature', a.shape)
