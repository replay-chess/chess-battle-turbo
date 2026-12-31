// Unit tests of the deletion seal (phase-10 plan §8.12; interface check 0.31): round trip, rotation (an old kid still
// opens), tamper and wrong-key refusal, the kid as additional data, and no plain text in the sealed bytes.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, it } from "node:test";
import { openSealed, sealText, sealedKid, SealError } from "./seal";

const k1 = { kid: "k1", key: randomBytes(32) };
const k2 = { kid: "k2", key: randomBytes(32) };

describe("account seal", () => {
  it("round-trips with the first key and names its kid", () => {
    const sealed = sealText("rohit.p+chess@fastmail.com", [k1, k2]);
    assert.equal(sealedKid(sealed), "k1");
    assert.equal(openSealed(sealed, [k2, k1]), "rohit.p+chess@fastmail.com");
    assert.equal(sealed.includes(Buffer.from("fastmail")), false);
  });

  it("opens a value sealed by a key that rotated to second place", () => {
    const sealed = sealText("a@b.co", [k1]);
    assert.equal(openSealed(sealed, [k2, k1]), "a@b.co");
  });

  it("refuses an unknown kid, a tampered body, a swapped kid and an empty ring", () => {
    const sealed = sealText("a@b.co", [k1]);
    assert.throws(() => openSealed(sealed, [k2]), SealError);
    const tampered = Buffer.from(sealed);
    tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 1;
    assert.throws(() => openSealed(tampered, [k1]), SealError);
    const swapped = Buffer.from(sealed);
    swapped.write("k2", 2, "ascii");
    assert.throws(() => openSealed(swapped, [{ kid: "k2", key: k1.key }]), SealError);
    assert.throws(() => sealText("a@b.co", []), SealError);
    assert.throws(() => openSealed(Buffer.from([2, 0]), [k1]), SealError);
  });

  it("uses a fresh iv per seal", () => {
    assert.notDeepEqual(sealText("same", [k1]), sealText("same", [k1]));
  });
});
