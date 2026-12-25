import { strict as assert } from "node:assert";
import { describe, it, test } from "node:test";
import { TOURNAMENT_PHASES } from "@repo/contracts/http/tournaments.plain";
import { resultsIndexable, resultsRedirect, roomRedirect, viewerKindOf } from "./routing";

const ent = (member: boolean, eligible: boolean) => ({ entitlement: { member, trial: { eligible } } });

describe("viewerKindOf (D12-9)", () => {
  it("signed out, member, trial-eligible, lapsed", () => {
    assert.equal(viewerKindOf(null), "signed_out");
    assert.equal(viewerKindOf(ent(true, false)), "member");
    // A member whose trial is still marked eligible is a member first (admins and paywall-off are members too).
    assert.equal(viewerKindOf(ent(true, true)), "member");
    assert.equal(viewerKindOf(ent(false, true)), "trial_eligible");
    assert.equal(viewerKindOf(ent(false, false)), "lapsed");
  });
});

describe("the /t/[slug] status router (§4.0)", () => {
  const slug = "sunday-fischer-cup-4yp";
  it("upcoming, lobby, live and finishing stay in the room; finished → results; cancelled → the list", () => {
    assert.equal(roomRedirect(slug, "upcoming"), null);
    assert.equal(roomRedirect(slug, "lobby"), null);
    assert.equal(roomRedirect(slug, "live"), null);
    assert.equal(roomRedirect(slug, "finishing"), null);
    assert.equal(roomRedirect(slug, "finished"), `/t/${slug}/results`);
    assert.equal(roomRedirect(slug, "cancelled"), `/tournaments?cancelled=${slug}`);
  });
  it("results answer only once finished; otherwise the room (cancelled → the list)", () => {
    assert.equal(resultsRedirect(slug, "finished"), null);
    for (const p of ["upcoming", "lobby", "live", "finishing"] as const) assert.equal(resultsRedirect(slug, p), `/t/${slug}`, p);
    assert.equal(resultsRedirect(slug, "cancelled"), `/tournaments?cancelled=${slug}`);
  });
  it("never loops: for every phase at most one of the two pages redirects, and never to itself", () => {
    for (const p of TOURNAMENT_PHASES) {
      const room = roomRedirect(slug, p);
      const results = resultsRedirect(slug, p);
      assert.notEqual(room, `/t/${slug}`, p);
      assert.notEqual(results, `/t/${slug}/results`, p);
      assert.ok(!(room === `/t/${slug}/results` && results === `/t/${slug}`), p);
    }
  });
});

// fix-r20 item 5: the SEO rule of the results page, as a production build applies it.
test("resultsIndexable: a finished public arena only", () => {
  assert.equal(resultsIndexable("public", true), true);
  assert.equal(resultsIndexable("public", false), false, "not finished yet");
  assert.equal(resultsIndexable("invite", true), false, "invite-only arenas are unlisted");
  assert.equal(resultsIndexable(null, true), false, "unknown");
});
