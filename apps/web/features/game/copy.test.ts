// copy.ts: the per-state strings of plan 4.3/4.8 and P1's copy rules (Title Case buttons, sentence-case toasts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { TOAST_KIND, absPly, type ToastCode } from "@repo/game-core/client/reducer";
import { LIT_STATES, type ResultView } from "@repo/game-core/client/viewState";
import { END_METHODS, type GameState } from "@repo/game-core/machine/types";
import { replayTranscript } from "@repo/game-core/testing/harness";
import { buildTranscript } from "@repo/game-core/testing/scenarios";
import {
  alreadyEndedLine,
  BUTTONS,
  copyCtx,
  headerRight,
  movesUntil,
  premoveLabel,
  resultCopy,
  statusText,
  subText,
  toastText,
  withLegendNames,
  ZONE,
} from "./copy";

const MINOR = new Set(["a", "an", "the", "to", "of", "for", "and", "or", "in", "on", "at", "as", "with"]);
function isTitleCase(text: string): boolean {
  const words = text.split(/[\s·:]+/).filter((w) => /\p{L}/u.test(w));
  return words.every((w, i) => {
    const letters = w.replace(/^[^\p{L}]+/u, "");
    if (i > 0 && MINOR.has(letters)) return true;
    return /^\p{Lu}/u.test(letters) || letters === "PGN";
  });
}

const state: GameState = replayTranscript(buildTranscript("your_move")).store.state;
const ctx = copyCtx(state); // White = knightowl_88, Black = martin_k; viewer White

test("every button label is Title Case", () => {
  for (const [key, value] of Object.entries(BUTTONS)) {
    const texts =
      key === "moreActions"
        ? [BUTTONS.moreActions([BUTTONS.resign, BUTTONS.flip, BUTTONS.soundItem])]
        : key === "newChallengeWith"
          ? [BUTTONS.newChallengeWith("Martin K")]
          : typeof value === "function"
          ? [value(true as never), value("b" as never)]
          : [value];
    for (const t of texts) assert.ok(isTitleCase(String(t)), `${key}: "${t}"`);
  }
});

test("every toast is sentence case, never empty, and has a kind", () => {
  for (const code of Object.keys(TOAST_KIND) as ToastCode[]) {
    const text = toastText(
      { code, kind: TOAST_KIND[code], at: 0, params: { text: "Hint 1 of 2: look at your king.", uci: "d1d7", canOfferAtPly: absPly(state) + 4 } },
      ctx,
      state,
      absPly(state),
    );
    assert.ok(text.length > 0, code);
    assert.match(text, /^\p{Lu}|^[a-z0-9_]+ /u, `${code}: "${text}"`);
    assert.doesNotMatch(text, /[\u{1F300}-\u{1FAFF}]/u, `${code} has an emoji`);
  }
});

test("design copy of the toast-led states (plan 4.3)", () => {
  const t = (code: ToastCode, params?: Record<string, string | number>) =>
    toastText({ code, kind: TOAST_KIND[code], at: 0, params }, ctx, state, 20);
  assert.equal(t("rejected"), "Move not accepted. The board is back in sync with the server.");
  assert.equal(t("premove_cancelled"), "Premove cancelled.");
  assert.equal(t("draw_declined", { canOfferAtPly: 24 }), "martin_k declined the draw. You can offer again in 2 moves.");
  assert.equal(t("opp_disconnected"), "martin_k disconnected. They have 30 seconds to reconnect.");
  assert.equal(t("opp_reconnected"), "martin_k reconnected.");
  assert.equal(t("reconnected", { san: "Bxd7+" }), "Back online. Bxd7+ was sent.");
  assert.equal(t("reconnected"), "Back online.");
  assert.equal(t("rematch_declined"), "martin_k declined the rematch.");
  assert.equal(t("rematch_expired", { reason: "left" }), "Rematch offer expired: martin_k left.");
  assert.equal(t("rematch_expired", { reason: "timeout" }), "Rematch offer expired.");
  // fix-r6: a late offer the server refused, and one refused because the opponent already left.
  assert.equal(t("rematch_expired", { reason: "closed" }), "The rematch window has closed. Start a new challenge with martin_k instead.");
  assert.equal(t("rematch_expired", { reason: "unavailable" }), "martin_k has left the game, so a rematch can’t be offered. Start a new challenge instead.");
  assert.equal(BUTTONS.newChallengeWith("martin_k"), "New Challenge with martin_k");
  assert.equal(t("server_error"), "Something went wrong on the game server.");
  assert.equal(t("already_ended"), "This game has already ended.");
  assert.equal(t("study_reconnect"), "Reconnecting… the study timer keeps running.");
});

test("status lines", () => {
  assert.equal(statusText({ code: "check" }, ctx, state), "Check · block, capture or move the king");
  assert.equal(statusText({ code: "choose_piece" }, ctx, state), "Choose a piece · Esc puts the pawn back");
  assert.equal(statusText({ code: "first_move_note" }, ctx, state), "Clocks start once both sides have made a first move.");
  // regression: game-core's hintView text already carries "Hint n of 2:" (status line read "Hint 2 of 2: Hint 2 of 2: …").
  assert.equal(statusText({ code: "hint", params: { level: 2, text: "Hint 2 of 2: play exd5." } }, ctx, state), "Hint 2 of 2: play exd5.");
  assert.equal(
    statusText({ code: "promotion_cancelled", params: { square: "b7" } }, ctx, state),
    "Promotion cancelled · the pawn is back on b7",
  );
});

test("player-bar sub lines carry the material when ahead", () => {
  const bar = { side: "w" as const, state: "" as const, sub: "your_move" as const, material: 4, tag: null, online: true };
  assert.equal(subText(bar, ctx), "Your move · +4 material");
  assert.equal(subText({ ...bar, sub: null }, ctx), "+4 material");
  assert.equal(subText({ ...bar, state: "thinking" }, ctx), "Thinking");
  assert.equal(subText({ ...bar, state: "waiting" }, ctx), "Not joined yet");
});

test("every end method has a result title and method line, for players and spectators", () => {
  for (const method of END_METHODS) {
    for (const kind of ["win", "loss", "draw", "neutral"] as const) {
      const r: ResultView = { kind, method, winner: kind === "draw" ? null : "w", ply: 33, moveNo: 17, beforeFirstMove: false, abortedBy: null, spectator: false };
      const c = resultCopy(r, ctx, state);
      assert.ok(c.title && c.method && c.kindLabel, `${method}/${kind}`);
      const s = resultCopy({ ...r, spectator: true }, ctx, state);
      assert.ok(s.title && s.method, `spectator ${method}`);
    }
  }
  const win = resultCopy({ kind: "win", method: "checkmate", winner: "w", ply: 33, moveNo: 17, beforeFirstMove: false, abortedBy: null, spectator: false }, ctx, state);
  assert.deepEqual(win, { kindLabel: "Victory", title: "You won by checkmate", method: "Checkmate · move 17" });
  const aborted = resultCopy({ kind: "neutral", method: "aborted", winner: null, ply: 0, moveNo: 1, beforeFirstMove: true, abortedBy: "opponent", spectator: false }, ctx, state);
  assert.equal(aborted.method, "Aborted by martin_k · not rated");
  // regression: p09-no-show-copy (verify-1 plan M1): a queued game the opponent never joined does not blame the player
  // who did ("Aborted by {name}"); it reads as plan §4.3 has it.
  const noShow = resultCopy({ kind: "neutral", method: "aborted", winner: null, ply: 0, moveNo: 1, beforeFirstMove: true, abortedBy: "no_show", spectator: false }, ctx, state);
  assert.equal(noShow.method, "Opponent didn't join · not rated");
  assert.equal(noShow.title, "Game aborted");
  assert.equal(BUTTONS.findAnotherOpponent, "Find Another Opponent");
});

test("already-ended line names the winner and the move", () => {
  const r: ResultView = { kind: "win", method: "checkmate", winner: "w", ply: 33, moveNo: 17, beforeFirstMove: false, abortedBy: null, spectator: false };
  assert.equal(alreadyEndedLine(r, ctx), "knightowl_88 won by checkmate on move 17.");
});

// fix-r8 A6 (staging pass 59201199: "Engine 2200 won by resignation on move 12." on an ended legend game).
test("a legend game names the engine's side by the legend's part, the member keeps their own name", () => {
  const legend = { me: "w" as const, spectator: false, bot: true, names: { w: "TestPool24 E2E", b: "Engine 2200" } };
  const named = withLegendNames(legend, { me: "Kasparov", opp: "Topalov" });
  const lost: ResultView = { kind: "loss", method: "resignation", winner: "b", ply: 23, moveNo: 12, beforeFirstMove: false, abortedBy: null, spectator: false };
  assert.equal(alreadyEndedLine(lost, named), "Topalov won by resignation on move 12.");
  assert.doesNotMatch(alreadyEndedLine(lost, named), /Engine/);
  const won: ResultView = { ...lost, kind: "win", method: "checkmate", winner: "w" };
  assert.equal(alreadyEndedLine(won, named), "TestPool24 E2E won by checkmate on move 12.");
  // Not a legend game (no parts), or a spectator: unchanged.
  assert.deepEqual(withLegendNames(legend, null), legend);
  assert.deepEqual(withLegendNames({ ...legend, spectator: true }, { me: "Kasparov", opp: "Topalov" }).names, legend.names);
});

test("helpers: premove label, draw cooldown in own moves, spectator header", () => {
  assert.equal(premoveLabel("4k3/3r4/8/8/8/8/8/3QK3 w - - 0 1", "d1d7"), "Qxd7");
  assert.equal(premoveLabel("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1", "e2e4"), "e4");
  // Castling premoves read as the move list writes them (dev recheck 2026-11-12: "Premove set: Kg1.").
  assert.equal(premoveLabel("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "e1g1"), "O-O");
  assert.equal(premoveLabel("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "e1c1"), "O-O-O");
  assert.equal(premoveLabel("r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1", "e8g8"), "O-O");
  assert.equal(premoveLabel("4k3/8/8/8/8/8/8/4K3 w - - 0 1", "e1f1"), "Kf1");
  assert.equal(movesUntil(24, 20), 2);
  assert.equal(movesUntil(21, 20), 1);
  assert.match(headerRight(state, true), /^Watching · /);
});

// fix-r27: a game aborted before its first move reads "· not rated" in the header too (it said "· RATED" next to the
// result line's "not rated"). Display only.
test("the header of a game aborted with no moves says not rated", () => {
  const rated: GameState = { ...state, header: { ...state.header, right: "Blitz 5+3 · rated" } };
  assert.equal(headerRight(rated, false), "Blitz 5+3 · rated", "a live game keeps its stakes");
  const aborted: GameState = {
    ...rated,
    phase: "ended",
    result: { ...(rated.result ?? {}), method: "aborted", winner: null, ply: rated.startPly } as NonNullable<GameState["result"]>,
  };
  assert.equal(headerRight(aborted, false), "Blitz 5+3 · not rated");
  assert.equal(headerRight({ ...aborted, header: { ...aborted.header, right: "Rematch · Blitz 5+3 · rated" } }, false), "Rematch · Blitz 5+3 · not rated");
  // Casual and unrated headers, and a finished game with moves, are unchanged.
  assert.equal(headerRight({ ...aborted, header: { ...aborted.header, right: "Blitz 5+3 · casual" } }, false), "Blitz 5+3 · casual");
  const played: GameState = { ...aborted, result: { ...aborted.result!, method: "resignation", winner: "w", ply: rated.startPly + 12 } as NonNullable<GameState["result"]> };
  assert.equal(headerRight(played, false), "Blitz 5+3 · rated");
});

test("all 50 lit states are covered by the copy tables (no state renders without text)", () => {
  assert.equal(LIT_STATES.length, 50);
});

// fix-r5 F12 (staging 2026-12-16 m12): no "Right-click" or "right-drag" on a touch screen.
test("touch wording: the premove toast and the study lines name what a finger can do", () => {
  const pm = { code: "premove_set" as ToastCode, kind: TOAST_KIND.premove_set, at: 0, params: { uci: "d1d7" } };
  assert.match(toastText(pm, ctx, state, 20), /Right-click or Esc to cancel\.$/);
  const touch = toastText(pm, ctx, state, 20, 0, { touch: true });
  assert.match(touch, /^Premove set: .+\. Tap the piece again to cancel\.$/);
  assert.doesNotMatch(touch, /right-click|esc/i);
  assert.doesNotMatch(ZONE.studyBodyTouch, /right-drag/i);
  assert.doesNotMatch(ZONE.legendStudyPlan(true), /right-drag/i);
  assert.match(ZONE.legendStudyPlan(false), /right-drag/);
});

// fix-r12 item D (staging 7428ca70: "Resignation · move 1" for a bot game resigned with no move made; "move 9" for a
// legend game from a position at move 10 resigned before the member's first move): no move in this game, no number.
test("a game ended before any move of its own says so, not the move before the game", () => {
  const lost: ResultView = { kind: "loss", method: "resignation", winner: "b", ply: 18, moveNo: 9, beforeFirstMove: true, abortedBy: null, spectator: false };
  assert.equal(resultCopy(lost, ctx, state).method, "Resignation · before the first move");
  assert.match(alreadyEndedLine(lost, ctx), /before the first move\.$/);
  const played: ResultView = { ...lost, ply: 19, moveNo: 10, beforeFirstMove: false };
  assert.equal(resultCopy(played, ctx, state).method, "Resignation · move 10");
});

// fix-r15 item 1 (staging 179a75a8: a friend game the stale rule cancelled read "Game aborted · No first move within 30 s
// · not rated"): the Cancelled copy with the true reason, from each side.
test("a friend game cancelled by the stale rule says the friend never connected, from each side", () => {
  const r = { kind: "aborted", method: "aborted", winner: null, ply: 0, moveNo: 1, beforeFirstMove: true, abortedBy: "stale", spectator: false } as unknown as ResultView;
  const friend = { ...state, mode: "FRIEND" as const, friendSide: "b" as const };
  const creator = resultCopy(r, copyCtx(friend), friend);
  assert.equal(creator.kindLabel, "Cancelled");
  assert.equal(creator.title, "Challenge cancelled");
  assert.equal(creator.method, "martin_k joined but never connected, so it was cancelled after 30 minutes · not rated");
  const asFriend = { ...friend, you: { role: "player" as const, color: "b" as const } };
  assert.equal(resultCopy(r, copyCtx(asFriend), asFriend).method, "You joined but never connected, so it was cancelled after 30 minutes · not rated");
  assert.doesNotMatch(creator.method, /first move/);
  // A first-move timeout keeps its own line.
  assert.match(resultCopy({ ...r, abortedBy: "timeout" }, copyCtx(friend), friend).method, /No first move within 30 s/);
});
