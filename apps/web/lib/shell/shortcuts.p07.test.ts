// P7 shortcut sections (phase-07 plan §4.2.5, §4.2.6, D17; V3Shortcuts): the coach screen's keys and the review's
// "Ask the coach" (A). `/` and Esc are the coach screen's declared overrides of Everywhere keys; anything else that
// reuses an Everywhere key still throws, and the rows are the keys the screen's listener really handles.
import assert from "node:assert/strict";
import { test } from "node:test";
import { coachKeyFor, type CoachKeyContext } from "@/features/coach/useCoachKeys";
import { reviewHotkeyFor, type ReviewKeyContext } from "@/features/review/keys/hotkeys";
import {
  COACH_SHORTCUTS,
  COACH_SHORTCUTS_VOICE,
  findCollisions,
  PAGE_GLOBAL_OVERRIDES,
  registerPageShortcuts,
  registerReviewShortcuts,
  REVIEW_COACH_SHORTCUTS,
  SHORTCUT_SECTIONS,
  shortcutSections,
} from "./shortcuts";

const global = SHORTCUT_SECTIONS.filter((s) => s.scope === "global");
const bindings = (rows: { keys: string[][] }[]) => rows.flatMap((r) => r.keys.map((k) => k.join(" ")));

test("the coach section lists §4.2.6's rows, Listen only in the voice variant", () => {
  assert.deepEqual(bindings(COACH_SHORTCUTS.rows).sort(), ["/", "Enter", "↑", "Esc", "1", "2", "3", "4", "B", "E"].sort());
  assert.deepEqual(bindings(COACH_SHORTCUTS_VOICE.rows).sort(), [...bindings(COACH_SHORTCUTS.rows), "Space"].sort());
  assert.equal(COACH_SHORTCUTS.title, "Coach");
});

test("the coach section's only clashes with Everywhere are its declared overrides (/ and Esc)", () => {
  const clashes = findCollisions([...global, COACH_SHORTCUTS_VOICE]);
  assert.deepEqual(clashes.map((c) => c.binding).sort(), ["/", "esc"]);
  assert.deepEqual([...(PAGE_GLOBAL_OVERRIDES.coach ?? [])].sort(), ["/", "esc"]);
  const off = registerPageShortcuts("coach", COACH_SHORTCUTS_VOICE);
  const listed = shortcutSections().find((s) => s.scope === "coach");
  assert.ok(listed, "listed while the page is mounted");
  assert.equal(listed.rows.length, COACH_SHORTCUTS_VOICE.rows.length);
  off();
  assert.ok(!shortcutSections().some((s) => s.scope === "coach"), "gone when the page leaves");
});

test("an override is per scope: the trainer may not take /, and the coach may not take ? or a chord", () => {
  assert.throws(() => registerPageShortcuts("bad", { title: "Bad", scope: "trainer", rows: [{ id: "x", label: "X", keys: [["/"]] }] }));
  assert.throws(() => registerPageShortcuts("bad2", { title: "Bad", scope: "coach", rows: [{ id: "y", label: "Y", keys: [["?"]] }] }));
  assert.throws(() => registerPageShortcuts("bad3", { title: "Bad", scope: "coach", rows: [{ id: "z", label: "Z", keys: [["G", "P"]] }] }));
  assert.throws(
    () =>
      registerPageShortcuts("dup", {
        title: "Dup",
        scope: "coach",
        rows: [
          { id: "a", label: "A", keys: [["/"]] },
          { id: "b", label: "B", keys: [["/"]] },
        ],
      }),
    /registerPageShortcuts\(dup\)/,
    "a duplicate inside the section is never an override",
  );
});

test("the coach rows are the keys the screen's listener handles", () => {
  const ctx: CoachKeyContext = { coarse: false, singleKeyEnabled: true, editable: false, modalOpen: false, menuOpen: false, onControl: false };
  const key = (k: string, code = "") => ({ key: k, code, metaKey: false, ctrlKey: false, altKey: false, repeat: false, isComposing: false, defaultPrevented: false });
  assert.equal(coachKeyFor(key("/", "Slash"), ctx), "focus");
  assert.equal(coachKeyFor(key("Escape", "Escape"), ctx), "escape");
  for (const n of ["1", "2", "3", "4"]) assert.equal(coachKeyFor(key(n, `Digit${n}`), ctx), `chip-${n}`);
  assert.equal(coachKeyFor(key("b", "KeyB"), ctx), "board");
  assert.equal(coachKeyFor(key("e", "KeyE"), ctx), "explain");
  assert.equal(coachKeyFor(key(" ", "Space"), ctx), "listen");
});

test("A on the review: its own section, no clash, and the review's key map has it (C stays the Coach tab)", () => {
  assert.deepEqual(findCollisions([...global, REVIEW_COACH_SHORTCUTS]), []);
  const review = SHORTCUT_SECTIONS.find((s) => s.scope === "review")!;
  assert.ok(!bindings(review.rows).includes("A"), "A is not one of P3's static review rows");
  const off = registerReviewShortcuts("coach", REVIEW_COACH_SHORTCUTS);
  assert.ok(shortcutSections({ reviewV3: true }).some((s) => s.scope === "review:coach"));
  off();
  const ctx: ReviewKeyContext = { coarse: false, singleKeyEnabled: true, editable: false, modalOpen: false, arrowWidget: false, onControl: false };
  const key = (k: string, code: string) => ({ key: k, code, metaKey: false, ctrlKey: false, altKey: false, repeat: false, isComposing: false, defaultPrevented: false });
  assert.equal(reviewHotkeyFor(key("a", "KeyA"), ctx), "ask-coach");
  assert.equal(reviewHotkeyFor(key("c", "KeyC"), ctx), "tab-coach");
});

test("titles are Title Case and labels sentence case", () => {
  for (const s of [COACH_SHORTCUTS_VOICE, REVIEW_COACH_SHORTCUTS]) {
    assert.match(s.title, /^[A-Z]/);
    for (const r of s.rows) assert.match(r.label, /^[A-Z][^.]*[^.]$/, r.label);
  }
});
