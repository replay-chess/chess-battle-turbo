// Challenge codes (phase-09 plan 8.9, 12.1).
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { randomBytes } from "node:crypto";
import {
  CHALLENGE_CODE_ALPHABET,
  CHALLENGE_CODE_RE,
  encodeChallengeCode,
  isChallengeCode,
  newChallengeCode,
} from "./challenge";

describe("challenge codes", () => {
  it("are 8 characters from the Crockford alphabet", () => {
    assert.equal(CHALLENGE_CODE_ALPHABET.length, 32);
    assert.equal(new Set(CHALLENGE_CODE_ALPHABET).size, 32);
    for (let i = 0; i < 1_000; i++) {
      const code = newChallengeCode();
      assert.equal(code.length, 8);
      assert.ok([...code].every((ch) => CHALLENGE_CODE_ALPHABET.includes(ch)), code);
      assert.ok(isChallengeCode(code));
    }
  });

  it("100,000 codes contain no I, L, O or U", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 100_000; i++) {
      const code = newChallengeCode();
      assert.ok(!/[ILOU]/.test(code), code);
      seen.add(code);
    }
    assert.ok(seen.size > 99_990, `only ${seen.size} distinct codes`);
  });

  it("encodes 40 bits big-endian, 5 bits per character", () => {
    assert.equal(encodeChallengeCode(new Uint8Array([0, 0, 0, 0, 0])), "00000000");
    assert.equal(encodeChallengeCode(new Uint8Array([255, 255, 255, 255, 255])), "ZZZZZZZZ");
    assert.equal(encodeChallengeCode(new Uint8Array([0, 0, 0, 0, 31])), "0000000Z");
    assert.equal(encodeChallengeCode(new Uint8Array([0, 0, 0, 0, 32])), "00000010");
    assert.throws(() => encodeChallengeCode(new Uint8Array(4)));
  });

  it("uses the random source it is given", () => {
    const code = newChallengeCode(() => new Uint8Array([0x12, 0x34, 0x56, 0x78, 0x9a]));
    assert.equal(code, encodeChallengeCode(new Uint8Array([0x12, 0x34, 0x56, 0x78, 0x9a])));
    assert.match(encodeChallengeCode(randomBytes(5)), CHALLENGE_CODE_RE);
  });

  it("isChallengeCode refuses lower case, I/L/O/U and wrong lengths", () => {
    for (const bad of ["8kq2abcd", "8KQ2ABCI", "8KQ2ABCL", "8KQ2ABCO", "8KQ2ABCU", "8KQ2ABC", "8KQ2ABCDE", 12345678, null]) {
      assert.equal(isChallengeCode(bad), false, String(bad));
    }
  });
});
