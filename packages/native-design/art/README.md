# 3D art

The list of ids, with the size and the use of each, is `art.json`. The art direction is in §13.2 of
`docs/native/analysis/05-design-system.md` and in the package README. Drop the files here and run
`pnpm --filter @repo/native-design build`. Missing files are listed by the build and do not stop it.

| Folder | Files for one id |
|---|---|
| `ios/` | `art_<id>_light.png`, `art_<id>_light@2x.png`, `art_<id>_light@3x.png`, and the same with `_dark` |
| `android/drawable-hdpi/`, `-xhdpi/`, `-xxhdpi/`, `-xxxhdpi/` | `art_<id>_light.webp`, `art_<id>_dark.webp` (1.5x, 2x, 3x, 4x) |

- The 1x size in pixels is `size` in `art.json`. A picture is complete when every file of the platform is there; a
  picture that is only partly there is reported and left out.
- `<id>` may be written with `-` or with `_`. The apps get `_`: `art_empty_games_light`.
- PNG and WebP with alpha, sRGB, at most 120 KB for the 3x file.
- Light has a soft contact shadow. Dark has a rim light, no shadow, and graphite lifted to `#3A3A3A`.
