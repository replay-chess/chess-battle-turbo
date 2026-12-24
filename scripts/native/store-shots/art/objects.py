"""3D objects that exist only for the store pictures, built with the frozen art kit (build/native/art/kit.py, ruling R27).

    ~/.config/replay-chess/build/native/art/blend objects.py [ids..] [light] [dark] [big|final]

Writes art_<id>_<theme>.png into build/native/store-shots/art (or $STORE_ART_OUT). "dark" is the ivory object for a dark
ground, "light" the near-black one for an ivory ground, as in the app."""
import os, sys
sys.path.insert(0, os.path.expanduser('~/.config/replay-chess/build/native/art'))
import kit
from kit import *

OUT = os.environ.get('STORE_ART_OUT') or os.path.expanduser('~/.config/replay-chess/build/native/store-shots/art')
os.makedirs(OUT, exist_ok=True); kit.FINAL = kit.TEST = OUT
kit.QUALITY['final'] = (2048, 1024, 128, .012)          # half the kit's render size: these are shown at 700 px or less


# They stand on the top edge of a phone, so what touches the ground is round or parallel to the camera: a turned base
# would touch the edge with one corner only.


def knight_(P, t):
    """1. The brand's knight on a brass base: your own game."""
    return group('g', [place(knight(P['hero']), (0, 0, .30), (0, 0, -30)), lathe('base', turned(sbox(-1.30, 0, 1.30, .32), r_out=.09), P['brass'], .012, 320)])


def fall(P, t):
    """2. The king at the moment he tips over."""
    k = king(P['hero'], P['brass'], 20); a = 24
    # he turns over the rim of his foot (radius 1.16), so the rim stays on the floor
    r = math.radians(a); return group('g', [place(k, (1.16 - 1.16 * math.cos(r), 0, 1.16 * math.sin(r)), (0, a, 0))])


def pattern(P, t):
    """5. The same pawn again and again; the glass picks one out."""
    row = [place(pawn(P['hero']), (x, 0, 0)) for x in (-2.07, 0, 2.07)]
    return group('g', row + [place(magnifier(P['brass'], P['second'], P['brass'], 1.42, 1.25, 38), (0, -1.45, 2.42))])


def plan(P, t):
    """6. A short list, one line done."""
    s = place(sheet_of_paper(P['hero'], P['second'], 2.5, 3.1, .10, 4), (0, 0, 1.75), (-7, 0, 0)); c = place(check(P['brass'], 1.5, .34, .17, .09), (.95, -.42, 1.15), (-7, 0, 0))
    return group('g', [plinth(P['second'], 3.1, 1.5, .34), place(s, (0, 0, 1.86)), c])


def clock_(P, t):
    """7. The clock of a tournament table."""
    return group('g', [chess_clock(P['hero'], P['second'], P['hero'], P['brass'])])


def opening(P, t):
    """8. An open book, a pawn on the marked square: the first move."""
    return group('g', [open_book(P['hero'], P['second'], 4.2, 3.0), place(tile(P, 1, 1, 1.75, .16, first='brass'), (1.0, -.1, .50)), place(pawn(P['hero']), (1.0, -.1, .66), scale=.84)])


def bishop_(P, t):
    """3. The app's own coach picture."""
    import coach; return coach.build(P, t)


def cabinet_(P, t):
    """4. The app's own Mistake Bank picture."""
    import entry_bank; return place(entry_bank.build(P, t), rot=(0, 0, 0))


OBJECTS = {'store-coach': bishop_, 'store-bank': cabinet_, 'store-knight': knight_, 'store-fall': fall, 'store-pattern': pattern, 'store-plan': plan, 'store-clock': clock_, 'store-opening': opening}
if __name__ == '__main__':
    ids = [a for a in sys.argv[sys.argv.index('--') + 1:] if a in OBJECTS] or list(OBJECTS)
    for i in ids:
        themes = [t for t in ('light', 'dark') if t in args()] or ['light', 'dark']; q = 'final' if 'final' in args() else 'big' if 'big' in args() else 'draft'
        for t in themes:
            scene(t); P = palette(t); root = group('root', [OBJECTS[i](P, t)]); fit(root); rig(t)
            render_object(i, t, root, q, shadow=False)      # it stands on the edge of a phone, not on a floor
