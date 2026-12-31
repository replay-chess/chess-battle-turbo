// fix-r29: page-relative timings and the in-app previous page.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isNewPage, msSincePageStart } from "./nav-history";

describe("nav-history (fix-r29)", () => {
  it("regression: board-ready-measured-from-document-load: a timing counts from this page's navigation start", () => {
    // The document loaded 230 s ago; the game page's navigation started at 232,000 ms and the board painted 941 ms later.
    assert.equal(msSincePageStart(232_941, 232_000), 941);
    // A hard load of the game page: the navigation start is the clock's zero.
    assert.equal(msSincePageStart(812.4, 0), 812);
    assert.equal(msSincePageStart(10, 50), 0, "never negative");
  });

  it("a navigation that keeps the path is not a new page", () => {
    assert.equal(isNewPage("/play?tab=bot", "/play"), false);
    assert.equal(isNewPage("https://x.test/game/abc", "/play"), true);
    assert.equal(isNewPage("/game/abc", "/game/abc"), false);
    assert.equal(isNewPage(undefined, "/play"), true);
  });
});
