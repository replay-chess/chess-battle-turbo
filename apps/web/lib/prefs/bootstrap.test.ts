// The pre-paint bootstrap (phase-10 plan §5.2 "Store seeding", §13 WP2.3): the inline script evaluated against a fake
// window/document — the server document lands in localStorage (keeping unsent leaves), the board and theme attributes
// are set from the same table as apply-css, another member's entry is ignored, and the JSON is script-safe.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { prefsSectionDefaults } from "@repo/contracts/http/preferences.plain";
import { PREF_ATTRS, prefAttributes } from "./apply-css";
import { bootstrapScript, needsInlineDoc, prefsCookieString, prefsCookieValue, scriptJson } from "./bootstrap";
import { PREFS_STORAGE_KEY } from "./storage-key";
import type { SectionPrefs } from "./store";

function sections(patch: (s: SectionPrefs) => void = () => undefined): SectionPrefs {
  const s = JSON.parse(JSON.stringify(prefsSectionDefaults())) as SectionPrefs;
  patch(s);
  return s;
}

function run(script: string, opts: { storage?: Map<string, string>; dark?: boolean; throwStorage?: boolean } = {}) {
  const map = opts.storage ?? new Map<string, string>();
  const attrs = new Map<string, string>();
  const classes = new Set<string>(["light"]);
  const style: Record<string, string> = {};
  const localStorage = {
    getItem: (k: string) => (opts.throwStorage ? (() => { throw new Error("blocked"); })() : (map.get(k) ?? null)),
    setItem: (k: string, v: string) => void map.set(k, v),
  };
  const window = { localStorage, matchMedia: () => ({ matches: !!opts.dark }) };
  const document = {
    documentElement: {
      setAttribute: (k: string, v: string) => void attrs.set(k, v),
      classList: { add: (c: string) => void classes.add(c), remove: (...c: string[]) => c.forEach((x) => classes.delete(x)) },
      style,
    },
  };
  new Function("window", "document", script)(window, document);
  return { map, attrs, classes, style };
}

describe("prefs bootstrap script", () => {
  it("cookie: `<ref>.<version>`; the document is inlined only when the browser holds another version or member", () => {
    assert.equal(prefsCookieValue("cabc", 7), "cabc.7");
    assert.equal(needsInlineDoc("cabc.7", "cabc", 7), false);
    assert.equal(needsInlineDoc("cabc.6", "cabc", 7), true);
    assert.equal(needsInlineDoc("cother.7", "cabc", 7), true);
    assert.equal(needsInlineDoc(undefined, "cabc", 0), true);
    assert.match(prefsCookieString("cabc", 7), /^rc_pv=cabc\.7; Path=\/; Max-Age=31536000; SameSite=Lax$/);
  });

  it("an inlined document is stored and applied before paint: board attributes, theme class, next-themes key", () => {
    const s = sections((x) => {
      x.board.theme = "walnut";
      x.board.coords = "outside";
      x.board.lastMove = false;
      x.pieces.shadow = "flat";
      x.appearance.theme = "dark";
      x.appearance.motion = "reduce";
    });
    const out = run(bootstrapScript("cabc", { version: 9, updatedAt: null, sections: s, play: { botStrength: 1600 } }));
    assert.equal(out.attrs.get("data-board-theme"), "walnut");
    assert.equal(out.attrs.get("data-board-coords"), "outside");
    assert.equal(out.attrs.get("data-board-last"), "off");
    assert.equal(out.attrs.get("data-piece-shadow"), "flat");
    assert.equal(out.attrs.get("data-motion"), "reduce");
    assert.ok(out.classes.has("dark") && !out.classes.has("light"));
    assert.equal(out.style.colorScheme, "dark");
    assert.equal(out.map.get("chess-battle-theme"), "dark");
    const stored = JSON.parse(out.map.get(PREFS_STORAGE_KEY)!);
    assert.equal(stored.u, "cabc");
    assert.equal(stored.version, 9);
    assert.deepEqual(stored.base, { botStrength: 1600 });
    // The script and apply-css agree on every attribute.
    for (const [attr] of PREF_ATTRS) assert.equal(out.attrs.get(attr), prefAttributes(s)[attr], attr);
  });

  it("without an inlined document: this member's localStorage entry (its unsent leaves on top) is applied", () => {
    const storage = new Map<string, string>();
    storage.set(PREFS_STORAGE_KEY, JSON.stringify({ u: "cabc", base: {}, pending: {}, version: 4, sections: sections(), sectionsPending: { board: { theme: "sage" } } }));
    const out = run(bootstrapScript("cabc", null), { storage });
    assert.equal(out.attrs.get("data-board-theme"), "sage");
    assert.ok(out.classes.has("light"), "system theme on a light OS");
  });

  it("an older stored version is replaced by the inline document, but this tab's unsent leaves are kept", () => {
    const storage = new Map<string, string>();
    storage.set(PREFS_STORAGE_KEY, JSON.stringify({ u: "cabc", base: {}, pending: { tc: "3+2" }, version: 2, sections: sections(), sectionsPending: { sound: { volume: 0 } } }));
    run(bootstrapScript("cabc", { version: 5, updatedAt: null, sections: sections(), play: {} }), { storage });
    const stored = JSON.parse(storage.get(PREFS_STORAGE_KEY)!);
    assert.equal(stored.version, 5);
    assert.deepEqual(stored.pending, { tc: "3+2" });
    assert.deepEqual(stored.sectionsPending, { sound: { volume: 0 } });
  });

  it("another member's entry, a system dark OS, blocked storage", () => {
    const storage = new Map<string, string>();
    storage.set(PREFS_STORAGE_KEY, JSON.stringify({ u: "cother", base: {}, pending: {}, version: 99, sections: sections((x) => (x.board.theme = "contrast")) }));
    const none = run(bootstrapScript("cabc", null), { storage });
    assert.equal(none.attrs.size, 0, "nothing applied from another member");
    const dark = run(bootstrapScript("cabc", { version: 1, updatedAt: null, sections: sections(), play: {} }), { dark: true });
    assert.ok(dark.classes.has("dark"));
    assert.doesNotThrow(() => run(bootstrapScript("cabc", null), { throwStorage: true }));
  });

  it("scriptJson cannot close the script element", () => {
    assert.equal(scriptJson("</script><b>&"), '"\\u003c/script\\u003e\\u003cb\\u003e\\u0026"');
    assert.doesNotMatch(bootstrapScript("c</script>", null), /<\/script>/);
  });
});
