// The legacy /play pickers (FIX-1): one legacy read keeps the referenceIds the page starts a game with and the shapes
// the page renders; a request the browser cut (navigation, offline) is not reported as an error, a server failure is.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { LegacyPickersData } from "@repo/contracts/http/catalog";
import { ApiError } from "@/lib/api/errors";
import { isReportableFailure, toStoreLists } from "./useDataStore";

const data: LegacyPickersData = {
  legends: [
    {
      id: "cmvy5lged0001slshphrgntv9",
      name: "Paul Morphy",
      era: "Romantic Era",
      profilePhotoUrl: "https://example.org/morphy.jpg",
      description: "The Opera Game.",
      playingStyle: "Open attacking play",
    },
  ],
  openings: [
    { id: "cmvy5lged0002slshphrgntv9", eco: "C50", name: "Italian Game" },
    { id: "cmvy5lged0003slshphrgntv9", eco: "C53", name: "Italian Game" },
  ],
};

test("the legacy read becomes the pickers' lists: ids = referenceIds, every opening row (variants included)", () => {
  const lists = toStoreLists(data);
  assert.deepEqual(lists.legends, [
    {
      id: "cmvy5lged0001slshphrgntv9",
      name: "Paul Morphy",
      era: "Romantic Era",
      profilePhotoUrl: "https://example.org/morphy.jpg",
      description: "The Opera Game.",
      playingStyle: "Open attacking play",
    },
  ]);
  assert.deepEqual(lists.openings.map((o) => [o.id, o.eco, o.name]), [
    ["cmvy5lged0002slshphrgntv9", "C50", "Italian Game"],
    ["cmvy5lged0003slshphrgntv9", "C53", "Italian Game"],
  ]);
});

test("a cut or offline request is not an error log; a server answer is", () => {
  for (const code of ["network", "offline", "aborted"] as const) {
    assert.equal(isReportableFailure(new ApiError({ status: 0, code, path: "/api/legacy/pickers" })), false, code);
  }
  assert.equal(isReportableFailure(new ApiError({ status: 500, code: "internal", path: "/api/legacy/pickers" })), true);
  assert.equal(isReportableFailure(new ApiError({ status: 0, code: "contract_mismatch", path: "/api/legacy/pickers" })), true);
  assert.equal(isReportableFailure(new TypeError("x is undefined")), true);
});
