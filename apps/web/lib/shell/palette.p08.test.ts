// ⌘K legends on slugs (phase-08 plan §4 S13 L7): CAT-1's cards filtered in the palette, rows to `/legends/<slug>`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CATALOG_LEGENDS_URL, catalogLegendRows, parseCatalogLegends } from "./palette";

const CARDS = [
  { slug: "paul-morphy", name: "Paul Morphy" },
  { slug: "jose-raul-capablanca", name: "José Raúl Capablanca" },
  { slug: "mikhail-tal", name: "Mikhail Tal" },
  { slug: "alexander-alekhine", name: "Alexander Alekhine" },
  { slug: "anatoly-karpov", name: "Anatoly Karpov" },
  { slug: "garry-kasparov", name: "Garry Kasparov" },
  { slug: "magnus-carlsen", name: "Magnus Carlsen" },
];

test("'morphy' → Paul Morphy on its slug, in the legends group", () => {
  assert.deepEqual(catalogLegendRows(CARDS, "morphy"), [
    { id: "legend-paul-morphy", group: "legends", title: "Paul Morphy", hint: "Legend", href: "/legends/paul-morphy" },
  ]);
});

test("word prefixes, any order, case and accents folded", () => {
  assert.deepEqual(
    catalogLegendRows(CARDS, "raul CAPA").map((r) => r.href),
    ["/legends/jose-raul-capablanca"],
  );
  assert.deepEqual(
    catalogLegendRows(CARDS, "a").map((r) => r.id),
    ["legend-alexander-alekhine", "legend-anatoly-karpov"],
  );
  assert.deepEqual(catalogLegendRows(CARDS, "orphy"), [], "a word prefix, not any substring");
  assert.deepEqual(catalogLegendRows(CARDS, "   "), []);
});

test("at most five rows", () => {
  const many = Array.from({ length: 9 }, (_, i) => ({ slug: `legend-${i}`, name: `Grand Master ${i}` }));
  assert.equal(catalogLegendRows(many, "grand").length, 5);
});

test("parses CAT-1's envelope and drops malformed cards", () => {
  assert.equal(CATALOG_LEGENDS_URL, "/api/legends");
  assert.deepEqual(parseCatalogLegends({ data: [{ slug: "paul-morphy", name: "Paul Morphy", ref: "x" }, { slug: "Bad Slug", name: "X" }, null, { name: "Y" }] }), [
    { slug: "paul-morphy", name: "Paul Morphy", ref: "x" },
  ]);
  assert.deepEqual(parseCatalogLegends({ success: true, data: { legends: [] } }), []);
  assert.deepEqual(parseCatalogLegends(null), []);
});
