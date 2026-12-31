import assert from "node:assert/strict";
import { test } from "node:test";
import { arrivedFromLink } from "./arrival";

const loc = { origin: "https://replaychess.example", pathname: "/join/XTX4FXM1" };
const first = "https://replaychess.example/join/XTX4FXM1";

test("regression (verify-2 UI #8): a link opened with no referrer (address bar, native chat apps) is from outside", () => {
  assert.equal(arrivedFromLink({ referrer: "" }, loc, first), true);
});

test("another site's referrer is from outside; this site's is not", () => {
  assert.equal(arrivedFromLink({ referrer: "https://chat.example/room/1" }, loc, first), true);
  assert.equal(arrivedFromLink({ referrer: "https://replaychess.example/play" }, loc, first), false);
});

test("a client-side visit from inside the app (the document was loaded on another path) keeps the focus", () => {
  assert.equal(arrivedFromLink({ referrer: "" }, loc, "https://replaychess.example/home"), false);
});

test("no navigation entry (an old browser): the referrer decides", () => {
  assert.equal(arrivedFromLink({ referrer: "" }, loc, null), true);
  assert.equal(arrivedFromLink({ referrer: "https://replaychess.example/play" }, loc, null), false);
});
