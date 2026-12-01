// Home's Start-here card with Phase 8 (plan §4 S13 L6): `learn-v3` on → "Play the Opera Game" opens the legend game.
import "@/test/helpers/server-only-stub";
import assert from "node:assert/strict";
import { test } from "node:test";
import { OPERA_FEN, startHereOf, type StartRow } from "./home.server";

const opera: StartRow = {
  ref: "cmwloro4r0007slfvaba6mrup",
  slug: "opera-game",
  fen: OPERA_FEN,
  sideToMove: "w",
  whitePlayerName: "Paul Morphy",
  blackPlayerName: "Duke Karl / Count Isouard",
  tournamentName: "Paris",
  moveNumber: 10,
  eventDate: new Date("1858-11-02T00:00:00Z"),
};

test("learn-v3 on: /play/legend/opera-game?entry=home", () => {
  assert.equal(startHereOf(opera, { legendPractice: true })?.href, "/play/legend/opera-game?entry=home");
});

test("learn-v3 off, or before the slug backfill: the legacy position page", () => {
  assert.equal(startHereOf(opera)?.href, "/position/cmwloro4r0007slfvaba6mrup");
  assert.equal(startHereOf({ ...opera, slug: null }, { legendPractice: true })?.href, "/position/cmwloro4r0007slfvaba6mrup");
});

test("another featured position keeps its position page (only the Opera Game is retargeted)", () => {
  const other = { ...opera, fen: "8/8/8/8/8/8/8/K6k w - - 0 1", slug: "some-position" };
  assert.equal(startHereOf(other, { legendPractice: true })?.href, "/position/cmwloro4r0007slfvaba6mrup");
});
