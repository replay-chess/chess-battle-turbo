// fix-r15 item 3 (staging 179a75a8: the 404 at /learn/lessons/<slug> carried two robots tags, "noindex" and "noindex,
// nofollow"): Next writes the 404's own noindex tag; the not-found metadata no longer adds a second one. One tag, on
// every 404 of the app, signed in and out.
import { expect, test } from "../play/_lib/challenge";

const PATHS = ["/learn/lessons/no-such-lesson", "/t/no-such-arena", "/game/cnosuchgame0000000000000", "/no-such-page", "/legends/no-such-legend", "/train/session/cbad/summary"];
/** Signed out, the member pages send to sign-in: only the public 404s. */
const PUBLIC_PATHS = ["/no-such-page", "/legends/no-such-legend", "/openings/no-such-opening"];

test("every 404 carries exactly one robots meta, noindex @p9 @p11", async ({ playerK, request }) => {
  test.setTimeout(120_000);
  for (const [who, get, paths] of [["signed in", (p: string) => playerK.page.request.get(p), PATHS], ["signed out", (p: string) => request.get(p), PUBLIC_PATHS]] as const) {
    for (const path of paths) {
      const res = await get(path);
      expect(res.status(), `${who} ${path}`).toBe(404);
      const tags = [...(await res.text()).matchAll(/<meta name="robots" content="([^"]*)"/g)].map((m) => m[1]);
      expect(tags, `${who} ${path}`).toEqual(["noindex"]);
    }
  }
});
