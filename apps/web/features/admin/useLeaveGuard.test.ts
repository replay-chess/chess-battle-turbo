// Which clicks the admin forms' leave guard holds (verify-1 UI finding 3); the dialog itself runs in
// e2e/specs/admin/positions.spec.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { heldHref } from "./useLeaveGuard";

const click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false };
const here = { origin: "https://replay.example.test", path: "/admin/positions?p=abc" };
const a = (href: string, over: Partial<{ target: string; hasDownload: boolean }> = {}) => ({ href, target: "", hasDownload: false, ...over });

describe("admin leave guard", () => {
  it("holds a plain click on a same-origin link to another page", () => {
    assert.equal(heldHref(click, a("https://replay.example.test/admin/legends"), here), "/admin/legends");
    assert.equal(heldHref(click, a("https://replay.example.test/admin/positions?p=xyz#f"), here), "/admin/positions?p=xyz#f");
  });
  it("lets through: no link, the same URL, another origin, a new tab, a download, a modified or non-primary click", () => {
    assert.equal(heldHref(click, null, here), null);
    assert.equal(heldHref(click, a("https://replay.example.test/admin/positions?p=abc"), here), null);
    assert.equal(heldHref(click, a("https://example.org/admin"), here), null);
    assert.equal(heldHref(click, a("https://replay.example.test/admin/legends", { target: "_blank" }), here), null);
    assert.equal(heldHref(click, a("https://replay.example.test/export.pgn", { hasDownload: true }), here), null);
    assert.equal(heldHref({ ...click, metaKey: true }, a("https://replay.example.test/admin/legends"), here), null);
    assert.equal(heldHref({ ...click, button: 1 }, a("https://replay.example.test/admin/legends"), here), null);
    assert.equal(heldHref({ ...click, defaultPrevented: true }, a("https://replay.example.test/admin/legends"), here), null);
  });
});
