// Streaming sentence splitter (phase-07 plan §8.10, §12.1 `sentences.test.ts`).
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { forceSplit, SENTENCE_MAX, SentenceSplitter, splitSentences } from "./sentences";

/** Feeds the chunks one by one and returns what each push gave, then the flush. */
function stream(chunks: readonly string[]): { pushes: string[][]; flushed: string[] } {
  const s = new SentenceSplitter();
  const pushes = chunks.map((c) => s.push(c));
  return { pushes, flushed: s.flush() };
}

describe("SentenceSplitter", () => {
  it("splits on . ! ? before an uppercase letter, a digit or a quote", () => {
    assert.deepEqual(splitSentences("Qd2 lets it pass. Rxf5 wins a piece! Why? 19.Rxf5 is the move. “Take it.” Done."), [
      "Qd2 lets it pass.",
      "Rxf5 wins a piece!",
      "Why?",
      "19.Rxf5 is the move.",
      "“Take it.”",
      "Done.",
    ]);
  });
  it("never splits a move number, a decimal, an abbreviation or an ellipsis", () => {
    assert.deepEqual(splitSentences("The line is 19. Rxf5 Bh2+ 20. Kh1 at +2.7 for you. Next."), [
      "The line is 19. Rxf5 Bh2+ 20. Kh1 at +2.7 for you.",
      "Next.",
    ]);
    assert.deepEqual(splitSentences("Quiet moves, e.g. Qc1, i.e. a waiting move, vs. Black. Then 18…Bg3 came. And 18... Bg3 too."), [
      "Quiet moves, e.g. Qc1, i.e. a waiting move, vs. Black.",
      "Then 18…Bg3 came.",
      "And 18... Bg3 too.",
    ]);
  });
  it("splits after a final number (“+2.7.”) and after “Move 19.”", () => {
    assert.deepEqual(splitSentences("The engine rates Rxf5 about +2.7. Qd2 is −0.6."), ["The engine rates Rxf5 about +2.7.", "Qd2 is −0.6."]);
    assert.deepEqual(splitSentences("Move 19. Black just played Bg3."), ["Move 19.", "Black just played Bg3."]);
  });
  it("splits after a number followed by a word that is not a move (“mate in 5. You …”)", () => {
    assert.deepEqual(splitSentences("Rc8+ starts a forced mate in 5. You lose about 11 win% points, so this is a missed chance."), [
      "Rc8+ starts a forced mate in 5.",
      "You lose about 11 win% points, so this is a missed chance.",
    ]);
    assert.deepEqual(splitSentences("Best was 20. O-O-O and 21. Nxe5+ after it. Then 3. Bb5!? came."), [
      "Best was 20. O-O-O and 21. Nxe5+ after it.",
      "Then 3. Bb5!? came.",
    ]);
    const { pushes, flushed } = stream(["It is mate in 5", ". R", "ook", " lifts help. In 5", ". R", "xf5 wins."]);
    assert.deepEqual(pushes, [[], [], [], ["It is mate in 5.", "Rook lifts help."], [], []]);
    assert.deepEqual(flushed, ["In 5. Rxf5 wins."]);
  });
  it("streams: chunks that split “19.”, “Rxf5” and “+2.7” across pushes", () => {
    const { pushes, flushed } = stream(["Rxf5 wins. The line is 19", ".Rx", "f5 Bh2+ 2", "0.Kh1 (+2", ".7). Qd", "2 let it go."]);
    assert.deepEqual(pushes, [["Rxf5 wins."], [], [], [], ["The line is 19.Rxf5 Bh2+ 20.Kh1 (+2.7)."], []]);
    assert.deepEqual(flushed, ["Qd2 let it go."]);
  });
  it("waits for the next character before deciding a boundary", () => {
    const s = new SentenceSplitter();
    assert.deepEqual(s.push("It hangs."), []);
    assert.deepEqual(s.push(" "), []);
    assert.deepEqual(s.push("e"), []);
    assert.equal(s.pending(), "It hangs. e");
    assert.deepEqual(s.push(".g. "), []);
    assert.deepEqual(s.push("Rxf5. Then"), ["It hangs. e.g. Rxf5."]);
    assert.deepEqual(s.flush(), ["Then"]);
  });
  it("a blank line is a boundary; flush returns the rest; empty sentences are dropped", () => {
    assert.deepEqual(splitSentences("First part\n\nSecond part."), ["First part", "Second part."]);
    assert.deepEqual(splitSentences("   "), []);
    const s = new SentenceSplitter();
    assert.deepEqual(s.push("No end yet"), []);
    assert.deepEqual(s.flush(), ["No end yet"]);
    assert.deepEqual(s.flush(), []);
  });
  it("force-splits a sentence over 400 characters at its last comma", () => {
    const long = `${"word ".repeat(70).trim()}, ${"more ".repeat(30).trim()}, and the end.`;
    assert.ok(long.length > SENTENCE_MAX);
    const parts = splitSentences(long);
    assert.ok(parts.every((p) => p.length <= SENTENCE_MAX));
    assert.ok(parts[0]!.endsWith(","));
    assert.equal(parts.join(" "), long);
    assert.deepEqual(forceSplit("a".repeat(450)).map((p) => p.length), [400, 50]);
  });
  it("a long run-on is split while streaming, so it cannot stall", () => {
    const s = new SentenceSplitter();
    const out = s.push(`${"move, ".repeat(80)}`);
    assert.ok(out.length >= 1);
    assert.ok(out.every((p) => p.length <= SENTENCE_MAX));
  });
});
