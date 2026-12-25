# 3D art

The list of ids, with the size and the use of each, is `art.json`. All 59 ids have their files. Style "bold" (ruling R27 in
`docs/native/ARCHITECTURE.md`): big simple forms, near-black, ivory and brass, light and dark swap their materials.

The files are made by the 3D kit, not by hand: `~/.config/replay-chess/build/native/art` (`README.md`, `INDEX.md`,
`contact-final.png`). `./export.sh --install` there writes them here. Then run `pnpm --filter @repo/native-design build`.
Missing files are listed by the build and do not stop it.

| Folder | Files for one id |
|---|---|
| `ios/` | `art_<id>_light.png`, `art_<id>_light@2x.png`, `art_<id>_light@3x.png`, and the same with `_dark` |
| `android/drawable-hdpi/`, `-xhdpi/`, `-xxhdpi/`, `-xxxhdpi/` | `art_<id>_light.webp`, `art_<id>_dark.webp` (1.5x, 2x, 3x, 4x) |

- The 1x size in pixels is `size` in `art.json`. A picture is complete when every file of the platform is there; a
  picture that is only partly there is reported and left out.
- `<id>` may be written with `-` or with `_`. The apps get `_`: `art_empty_games_light`.
- PNG and WebP with alpha, sRGB. Aim at 120 KB for the 3x file. The PNG of the three `result-*` pictures (240 pt), of
  `onb-welcome` (200 pt) and of `ms-legend-set` is larger, up to 250 KB. A phone gets its own scale only.
- Light has a soft contact shadow. Dark has a rim light, no shadow, and a near-black that is lifted so it reads on black.
- Each milestone has a second picture for "not reached yet": `ms-<kind>-locked`. `milestone-locked` is for places that do not
  know the kind; it shows `ms-podium-locked`.
