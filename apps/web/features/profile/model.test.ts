// The profile screen's pure rules (phase-10 plan §4.1-§4.3, §5.2): URL state, labels, hrefs, the chart geometry.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PRESENCE_TICKET_REFRESH_MS } from "@repo/contracts/socket/presence";
import { demoPublic } from "./fixtures";
import {
  activeFilters,
  challengeHref,
  chartPoints,
  distinctInstants,
  compactMetaLine,
  gameHref,
  gamesFilterOf,
  h2hLine,
  metaLine,
  missingHandleOf,
  poolOf,
  profileLink,
  profileSearch,
  signed,
  suggestionQuery,
  tabOf,
} from "./model";
import { presenceFrameFor, TICKET_REFRESH_MS } from "./usePresence";

describe("profile URL state", () => {
  it("tab, pool and the Games filter come from the URL; unknown values fall back", () => {
    assert.equal(tabOf(new URLSearchParams("tab=stats")), "stats");
    assert.equal(tabOf({ tab: "nope" }), "overview");
    assert.equal(poolOf({ pool: "rapid" }, "blitz"), "rapid");
    assert.equal(poolOf({ pool: "x" }, "blitz"), "blitz");
    assert.deepEqual(gamesFilterOf(new URLSearchParams("result=loss&src=lichess,replay&legend=1&q=sic"), true), {
      result: "loss",
      src: "lichess,replay",
      legend: true,
      q: "sic",
    });
    assert.deepEqual(gamesFilterOf(new URLSearchParams("src=replay,chesscom,lichess&q=s"), true), {}, "every source = no filter; 1 char never searches");
    assert.deepEqual(gamesFilterOf(new URLSearchParams("src=chesscom"), false), {}, "src only on the own page (PLY-3 is Replay only)");
  });

  it("profileSearch writes tab/pool/filter and keeps other params; overview drops the tab", () => {
    const base = new URLSearchParams("as=public&tab=games");
    assert.equal(profileSearch(base, { tab: "overview" }), "?as=public");
    assert.equal(profileSearch(base, { filter: { result: "win", legend: true } }), "?as=public&tab=games&result=win&legend=1");
    assert.equal(profileSearch(new URLSearchParams(), { pool: "rapid" }), "?pool=rapid");
    assert.equal(profileSearch(new URLSearchParams("pool=rapid"), { pool: null }), "");
    assert.equal(activeFilters({ result: "win", src: "replay", q: "x" }), 2, "the search box is not a filter dimension");
  });
});

describe("profile labels and links", () => {
  it("the meta lines read like the boards", () => {
    const body = demoPublic({ own: true });
    assert.equal(metaLine(body), "JOINED AUG 2024 · 412 GAMES · BLITZ 1184");
    assert.equal(compactMetaLine(body), "BLITZ 1184 · 412 GAMES · CHESS.COM");
    // fix-r9 item 7: the own count includes imported games (every source); with a linked account it says so.
    assert.equal(metaLine(body, "own"), "JOINED AUG 2024 · 412 GAMES INCL. IMPORTED · BLITZ 1184");
    assert.equal(compactMetaLine(body, "own"), "BLITZ 1184 · 412 GAMES INCL. IMPORTED · CHESS.COM");
    // fix-r10 item 2: the imported count decides it, not the link: linked with nothing imported is Replay games only;
    // imported games kept after an unlink still say so; another player's count never does.
    const linkedNone = { ...body, player: { ...body.player, gamesImported: 0 } };
    assert.equal(metaLine(linkedNone, "own"), "JOINED AUG 2024 · 412 GAMES · BLITZ 1184");
    const unlinkedKept = { ...body, player: { ...body.player, linked: [], gamesImported: 30 } };
    assert.equal(metaLine(unlinkedKept, "own"), "JOINED AUG 2024 · 412 GAMES INCL. IMPORTED · BLITZ 1184");
    assert.equal(metaLine({ ...body, player: { ...body.player, gamesImported: 30 } }, "other"), "JOINED AUG 2024 · 412 GAMES · BLITZ 1184");
    const fresh = demoPublic({ own: true, newUser: true });
    assert.equal(metaLine(fresh), "JOINED AUG 2024 · 0 GAMES");
    const limited = demoPublic({ privateAccess: true });
    assert.equal(metaLine(limited), "JOINED AUG 2024 · BLITZ 1184", "no games count for a private profile");
    // verify-1 UI 13: a provisional rating carries its "?" on the phone line as on the desktop one.
    const provisional = { ...body, player: { ...body.player, ratings: { ...body.player.ratings, blitz: { ...body.player.ratings.blitz!, provisional: true } } } };
    assert.equal(metaLine(provisional), "JOINED AUG 2024 · 412 GAMES · BLITZ 1184?");
    assert.equal(compactMetaLine(provisional), "BLITZ 1184? · 412 GAMES · CHESS.COM");
  });

  it("game rows open the review on the own page, the finished game elsewhere, sign-in for a guest", () => {
    assert.equal(gameHref({ ref: "cabc" }, "own"), "/review/cabc");
    assert.equal(gameHref({ ref: "cabc" }, "other"), "/game/cabc");
    assert.equal(gameHref({ ref: "cabc" }, "guest"), "/sign-in?redirect_url=%2Fgame%2Fcabc");
    assert.equal(challengeHref("martin_k"), "/play?tab=friend&opponent=martin_k");
    assert.equal(profileLink("martin_k"), "https://www.playchess.tech/@martin_k");
    assert.equal(h2hLine({ w: 3, d: 1, l: 2, recent: [], last: null }), "3 Wins 1 Draw 2 Losses");
    assert.equal(h2hLine({ w: 1, d: 0, l: 1, recent: [], last: null }), "1 Win 0 Draws 1 Loss");
    assert.equal(signed(38), "+38");
    assert.equal(signed(-12), "−12");
    assert.equal(signed(0), "±0");
    assert.equal(signed(null), "—");
  });

  it("the chart scales points into the box and marks the newest peak", () => {
    const pts = chartPoints(
      [
        [0, 1100],
        [10, 1200],
        [20, 1150],
        [30, 1200],
      ],
      600,
      150,
    );
    assert.equal(pts.xs[0], 8);
    assert.equal(pts.xs[3], 592);
    assert.equal(pts.ys[0], 142, "lowest rating at the bottom");
    assert.deepEqual(pts.peak, { x: pts.xs[3], y: 8 }, "a tie marks the newest high");
    assert.match(pts.d, /^M8\.0,142\.0 L/);
    assert.deepEqual(chartPoints([], 600, 150), { d: "", peak: null, xs: [], ys: [] });
  });

  it("not-found: the handle from any of the three URL forms; the suggestion query is its first characters", () => {
    assert.equal(missingHandleOf("/@martin_kk"), "martin_kk");
    assert.equal(missingHandleOf("/u/martin_kk"), "martin_kk");
    assert.equal(missingHandleOf("/p/martin_kk?x=1"), "martin_kk");
    assert.equal(missingHandleOf("/settings"), "");
    assert.equal(suggestionQuery("@martin_kk"), "mart");
    assert.equal(suggestionQuery("ab"), "ab");
  });
});

describe("presence frames", () => {
  it("only frames for the watched user count; activity only while online", () => {
    assert.deepEqual(presenceFrameFor({ userRef: "u1", online: true, activity: { kind: "game", gameRef: "g", label: "Blitz 5+3", spectatable: true } }, "u1"), {
      online: true,
      activity: { kind: "game", gameRef: "g", label: "Blitz 5+3", spectatable: true },
    });
    assert.deepEqual(presenceFrameFor({ userRef: "u1", online: false, activity: { kind: "game" } }, "u1"), { online: false, activity: null });
    assert.equal(presenceFrameFor({ userRef: "u2", online: true }, "u1"), null);
    assert.equal(presenceFrameFor({ online: "yes" }, "u1"), null);
    assert.equal(presenceFrameFor(null, "u1"), null);
  });

  it("the client's ticket refresh equals the contract's (a value import would put zod in the page)", () => {
    assert.equal(TICKET_REFRESH_MS, PRESENCE_TICKET_REFRESH_MS);
  });
});

it("chartPoints: two points at one instant are one (no vertical drop at the left edge; verify-1 P13 UI F8)", () => {
  const same: [number, number][] = [[100, 1200], [100, 1215], [200, 1230], [300, 1210]];
  assert.deepEqual(distinctInstants(same), [[100, 1215], [200, 1230], [300, 1210]]);
  const p = chartPoints(same, 600, 150);
  assert.equal(p.xs.length, 3);
  assert.equal(new Set(p.xs.map((x) => x.toFixed(1))).size, 3, "every x distinct");
  assert.deepEqual(chartPoints([[5, 1000], [5, 1010]], 600, 150).xs, [300], "a single instant is one centred point");
});
