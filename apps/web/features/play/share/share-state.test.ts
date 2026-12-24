import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canReportShare, clockLabel, eyebrowOf, presetKeyOf, ratingNumber, reportMailHref, shareViewerOf, signInHref, signUpHref, tagsOf, viewStateOf, type ViewerFacts } from "./share-state";

const BASE: ViewerFacts = {
  signedIn: true,
  member: true,
  viewerRef: "cviewer000000000000000001",
  ownerRef: "cowner0000000000000000001",
  reason: null,
  name: "knightowl_88",
  ratingLabel: "Blitz 1184",
  price: { priceCents: 499, interval: "month" },
};

describe("share-state (phase-09 plan §4.7, §11.1)", () => {
  it("signed out → the public preview with the trial CTA", () => {
    const v = shareViewerOf({ ...BASE, signedIn: false, member: false, viewerRef: null, name: null, ratingLabel: null });
    assert.equal(v.access, "signed_out");
    assert.equal(v.owner, false);
    assert.equal(v.name, "You");
    assert.equal(v.rating, null);
    assert.equal(viewStateOf(v), "signed_out");
  });

  it("signed in without membership → paywalled with the reason (never trialled → trial_available)", () => {
    const never = shareViewerOf({ ...BASE, member: false, reason: null });
    assert.equal(never.access, "paywalled");
    assert.equal(never.reason, "trial_available");
    assert.equal(viewStateOf(never), "paywalled");
    assert.equal(shareViewerOf({ ...BASE, member: false, reason: "trial_used" }).reason, "trial_used");
  });

  it("a member → default; the owner → the owner variant (even lapsed)", () => {
    assert.equal(viewStateOf(shareViewerOf(BASE)), "default");
    const owner = shareViewerOf({ ...BASE, ownerRef: BASE.viewerRef });
    assert.equal(owner.owner, true);
    assert.equal(viewStateOf(owner), "owner");
    const lapsedOwner = shareViewerOf({ ...BASE, member: false, reason: "expired", ownerRef: BASE.viewerRef });
    assert.equal(lapsedOwner.access, "paywalled");
    assert.equal(lapsedOwner.owner, true);
    // A share whose owner is gone never matches a viewer.
    assert.equal(shareViewerOf({ ...BASE, ownerRef: null }).owner, false);
  });

  it("the bottom bar's rating number comes from the shell label", () => {
    assert.equal(ratingNumber("Blitz 1184"), "1184");
    assert.equal(ratingNumber("Rapid 1231?"), "1231?");
    assert.equal(ratingNumber(null), null);
    assert.equal(ratingNumber("No rating"), null);
  });

  it("report: what someone else wrote, never to the sharer; signed out it is a mail with the link", () => {
    const sharer = { displayName: "lucena_now", username: null, ref: "c1" };
    assert.equal(canReportShare({ note: "Find it", sharer: null }, { owner: false }), true, "also when the name is hidden");
    assert.equal(canReportShare({ note: null, sharer }, { owner: false }), true, "a name can be offensive too");
    assert.equal(canReportShare({ note: null, sharer: null }, { owner: false }), false, "only a position: nothing to report");
    assert.equal(canReportShare({ note: "Find it", sharer }, { owner: true }), false);
    const mail = new URL(reportMailHref("https://playchess.tech/s/8kq2xh4m"));
    assert.equal(mail.protocol, "mailto:");
    assert.equal(mail.pathname, "hello@playchess.tech");
    assert.equal(mail.searchParams.get("subject"), "Report a shared position");
    assert.match(mail.searchParams.get("body") ?? "", /https:\/\/playchess\.tech\/s\/8kq2xh4m/);
  });

  it("eyebrow: the sharer, an anonymous sharer, or 'Shared by you'", () => {
    const lucena = { displayName: "lucena_now", username: null, ref: "c1" };
    assert.equal(eyebrowOf({ sharer: lucena, title: "Kasparov vs Topalov, 1999" }, false), "Shared position · from lucena_now");
    assert.equal(eyebrowOf({ sharer: null, title: null }, false), "Shared position · from a Replay Chess player");
    assert.equal(eyebrowOf({ sharer: null, title: null }, true), "Shared by you");
    // A game share's title already names the sharer: the eyebrow does not repeat it (verify-2 UI #3).
    assert.equal(eyebrowOf({ sharer: lucena, title: "From lucena_now's game" }, false), "Shared position");
    assert.equal(eyebrowOf({ sharer: null, title: "From a Replay Chess player's game" }, false), "Shared position");
  });

  it("tags: side to move, the subtitle when it adds something, themes", () => {
    assert.deepEqual(tagsOf({ sideToMove: "w", subtitle: "After 23…Qd6", themes: ["sacrifice", "king-hunt"] }), [
      "White to move",
      "After 23…Qd6",
      "sacrifice",
      "king hunt",
    ]);
    assert.deepEqual(tagsOf({ sideToMove: "b", subtitle: "Black to move", themes: [] }), ["Black to move"]);
    // A game share's subtitle: the move number only, the side is already the first tag (verify-2 UI #3).
    assert.deepEqual(tagsOf({ sideToMove: "w", subtitle: "Move 29 · White to move", themes: [] }), ["White to move", "Move 29"]);
  });

  it("clocks and links", () => {
    assert.equal(clockLabel({ initialSeconds: 300, incrementSeconds: 0 }), "5:00");
    assert.equal(presetKeyOf({ initialSeconds: 300, incrementSeconds: 0 }), "5+0");
    assert.equal(signUpHref("8kq2xh4m"), "/pricing?reason=required&redirect_url=%2Fs%2F8kq2xh4m");
    assert.equal(signInHref("8kq2xh4m"), "/sign-in?redirect_url=%2Fs%2F8kq2xh4m");
  });
});
