// The catalogue version (phase-08 plan §8.10): stable for equal data, changes when one row changes.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { catalogVersionOf, VERSION_RE, volumeHash } from "./version";

const h = (x: string) => ({ legends: x, positions: "22222222", openings: { a: "a", b: "b", c: "c", d: "d", e: "e" }, lessons: "33333333" });

describe("catalogue version", () => {
  it("volumeHash is 8 hex, stable for equal data, different when a row changes", () => {
    const rows = [{ slug: "paul-morphy", n: 1 }];
    assert.match(volumeHash(rows), VERSION_RE);
    assert.equal(volumeHash(rows), volumeHash([{ slug: "paul-morphy", n: 1 }]));
    assert.notEqual(volumeHash(rows), volumeHash([{ slug: "paul-morphy", n: 2 }]));
  });
  it("catalogVersionOf combines every volume hash", () => {
    assert.match(catalogVersionOf(h("11111111")), VERSION_RE);
    assert.equal(catalogVersionOf(h("11111111")), catalogVersionOf(h("11111111")));
    assert.notEqual(catalogVersionOf(h("11111111")), catalogVersionOf(h("11111112")));
    const other = { ...h("11111111"), openings: { a: "a", b: "b", c: "x", d: "d", e: "e" } };
    assert.notEqual(catalogVersionOf(other), catalogVersionOf(h("11111111")));
  });
  it("what the answers hold besides the volumes (article links, their shape) counts too (native 01 B8)", () => {
    const base = catalogVersionOf({ ...h("11111111"), static: "aaaaaaaa" });
    assert.match(base, VERSION_RE);
    assert.equal(base, catalogVersionOf({ ...h("11111111"), static: "aaaaaaaa" }));
    assert.notEqual(base, catalogVersionOf({ ...h("11111111"), static: "bbbbbbbb" }));
    assert.notEqual(base, catalogVersionOf(h("11111111")));
  });
});
