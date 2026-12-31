// The challenge user-room handler (phase-09 plan §5.5): frames are shape-checked before anything acts on them (the
// accepted toast links to the game), an accept patches the cached projection to accepted without a fetch, the share
// page's watched codes are skipped by the global hook, and the toast copy matches §5.5.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { challengePublicFixture, P09_CHALLENGE_CODE, P09_GAME_REF } from "@repo/contracts/http/fixtures/p09";
import type { ChallengePublic } from "@repo/contracts/http/challenges";
import { ChallengeAcceptedEvent, ChallengeDeclinedEvent } from "@repo/contracts/socket/user";
import { qk } from "@/lib/api/keys";
import {
  acceptedToast,
  applyChallengeAccepted,
  challengeFrameOf,
  declinedToast,
  isWatchedChallenge,
  watchChallenge,
  type ChallengeAcceptedFrame,
} from "./challenge";

const accepted = { v: 1, code: P09_CHALLENGE_CODE, gameRef: P09_GAME_REF, by: { displayName: "knightowl_88" } } as const;

describe("challenge handler", () => {
  it("accepts only well-formed frames (the contract's own examples parse the same)", () => {
    assert.ok(ChallengeAcceptedEvent.safeParse(accepted).success);
    assert.deepEqual(challengeFrameOf("challenge:accepted", accepted), accepted);
    assert.equal(challengeFrameOf("challenge:accepted", { ...accepted, gameRef: "javascript:alert(1)" }), null);
    assert.equal(challengeFrameOf("challenge:accepted", { ...accepted, code: "8kq2xm7p" }), null);
    assert.equal(challengeFrameOf("challenge:accepted", null), null);
    const declined = { v: 1, code: P09_CHALLENGE_CODE, by: { displayName: "Maya" } };
    assert.ok(ChallengeDeclinedEvent.safeParse(declined).success);
    assert.deepEqual(challengeFrameOf("challenge:declined", declined), declined);
    assert.deepEqual(challengeFrameOf("challenge:declined", { v: 1, code: P09_CHALLENGE_CODE, by: { displayName: "  " } })?.by, { displayName: "Your friend" });
  });

  it("an accept patches the cached link to accepted with its game, without a fetch; no cache entry → nothing", () => {
    const qc = new QueryClient();
    applyChallengeAccepted(qc, accepted as ChallengeAcceptedFrame);
    assert.equal(qc.getQueryData(qk.games.challenge(P09_CHALLENGE_CODE)), undefined);
    qc.setQueryData<ChallengePublic>(qk.games.challenge(P09_CHALLENGE_CODE), challengePublicFixture("open"));
    applyChallengeAccepted(qc, accepted as ChallengeAcceptedFrame);
    const c = qc.getQueryData<ChallengePublic>(qk.games.challenge(P09_CHALLENGE_CODE))!;
    assert.equal(c.status, "accepted");
    assert.equal(c.gameRef, P09_GAME_REF);
  });

  it("a mounted share page owns its code until it unmounts (twice mounted → needs two releases)", () => {
    assert.equal(isWatchedChallenge(P09_CHALLENGE_CODE), false);
    const a = watchChallenge(P09_CHALLENGE_CODE);
    const b = watchChallenge(P09_CHALLENGE_CODE);
    assert.equal(isWatchedChallenge(P09_CHALLENGE_CODE), true);
    a();
    assert.equal(isWatchedChallenge(P09_CHALLENGE_CODE), true);
    b();
    assert.equal(isWatchedChallenge(P09_CHALLENGE_CODE), false);
  });

  it("toast copy (§5.5)", () => {
    assert.equal(acceptedToast(accepted), "knightowl_88 accepted your challenge");
    assert.equal(declinedToast({ by: { displayName: "Maya" } }), "Maya declined. The link still works for someone else.");
  });
});

// fix-r7 (staging run 9): "New Challenge with <name>" reaches the opponent: the frame, the toast copy and the link.
describe("challenge:invited", () => {
  it("a valid frame becomes the toast's text and the join link; anything else is dropped", async () => {
    const { invitedFrameOf, invitedHref, invitedToast } = await import("./challenge");
    const ev = invitedFrameOf({ v: 1, code: P09_CHALLENGE_CODE, from: { displayName: "TestPool23 E2E" }, tc: "3+2" });
    assert.ok(ev);
    assert.equal(invitedToast(ev), "TestPool23 E2E challenges you to a new game (3+2)");
    assert.equal(invitedHref(ev), `/join/${P09_CHALLENGE_CODE}`);
    assert.equal(invitedFrameOf({ v: 1, code: "nope", from: { displayName: "x" }, tc: "3+2" }), null);
    assert.equal(invitedFrameOf(null), null);
    assert.equal(invitedToast(invitedFrameOf({ v: 1, code: P09_CHALLENGE_CODE, from: { displayName: " " }, tc: "<b>" })!), "Your opponent challenges you to a new game");
  });
});
