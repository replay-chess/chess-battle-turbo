# Pieces

The owner's twelve piece pictures, the same art as `apps/web/public/chess-icons` (ARCHITECTURE R13 and R17).

`png/wk.png`, `wq`, `wr`, `wb`, `wn`, `wp`, `bk`, `bq`, `br`, `bb`, `bn`, `bp`: square PNGs with a transparent background, any size, but one size
for all twelve. The build refuses anything else.

| Platform | Goes to |
|---|---|
| iOS | `Assets.xcassets/piece_wk.imageset`, one picture without a scale |
| Android | `res/drawable-nodpi/piece_wk.png` |

**To put in larger masters,** replace the twelve files and run `pnpm --filter @repo/native-design build`. Names, code and `masterPixels` follow.
A test compares outline and colours with the web pictures, so other art cannot slip in.

How to draw them (canvas at 85 % of the square, shadows, caching, never upscale): the board section of the main README.
