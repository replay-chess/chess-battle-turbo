import assert from "node:assert/strict";
import { test } from "node:test";
import {
  askChips,
  askQuestion,
  askRowLabel,
  buildPaletteRows,
  filterRows,
  legendRows,
  legendSearchUrl,
  PALETTE_ASK_COPY,
  PALETTE_ASK_PLACEHOLDER,
  parseLegendSearch,
  STATIC_ASK_CHIPS,
} from "./palette";

const me = { referenceId: "ref" };
const rows = (over: Partial<Parameters<typeof buildPaletteRows>[0]> = {}) =>
  buildPaletteRows({ me, isAdmin: false, theme: "light", ...over });

test('"tour" leaves Tournaments only', () => {
  assert.deepEqual(
    filterRows(rows(), "tour").map((r) => r.id),
    ["tournaments"],
  );
  assert.deepEqual(
    filterRows(rows(), "  TOUR ").map((r) => r.id),
    ["tournaments"],
  );
});

test('"" gives the curated order', () => {
  assert.deepEqual(
    filterRows(rows(), "").map((r) => r.id),
    [
      "play",
      "tournaments",
      "legends",
      "openings",
      "profile",
      "membership",
      "find-opponent",
      "challenge",
      "shortcuts",
      "theme",
      "signout",
    ],
  );
});

test("the hint is searchable and group order is kept", () => {
  assert.deepEqual(
    filterRows(rows(), "g then").map((r) => r.id),
    ["play", "legends"],
  );
  const order = ["goto", "actions", "legends"];
  const groups = filterRows(rows({ isAdmin: true }), "a").map((r) => order.indexOf(r.group));
  assert.deepEqual(
    groups,
    [...groups].sort((a, b) => a - b),
  );
});

test("the admin row appears only for admins; sign out not in demo", () => {
  assert.equal(
    rows().some((r) => r.id === "admin"),
    false,
  );
  assert.equal(
    rows({ isAdmin: true }).some((r) => r.id === "admin"),
    true,
  );
  assert.equal(
    rows({ demo: true }).some((r) => r.id === "signout"),
    false,
  );
});

test("hrefs: own profile and membership, hashes in demo", () => {
  const byId = (rs: ReturnType<typeof rows>, id: string) => rs.find((r) => r.id === id);
  assert.equal(byId(rows(), "profile")?.href, "/profile/ref");
  assert.equal(byId(rows(), "membership")?.href, "/profile/ref#membership");
  assert.equal(byId(rows({ demo: true }), "profile")?.href, "#profile");
  assert.equal(byId(rows({ demo: true }), "membership")?.href, "#membership");
  assert.equal(byId(rows(), "find-opponent")?.href, "/queue?time=300&increment=3");
});

test("the theme row offers the other theme", () => {
  assert.equal(rows({ theme: "light" }).find((r) => r.id === "theme")?.title, "Switch to Dark Theme");
  assert.equal(rows({ theme: "dark" }).find((r) => r.id === "theme")?.title, "Switch to Light Theme");
});

test("legend rows keep only isVisible and cap at 5", () => {
  const legends = Array.from({ length: 8 }, (_, i) => ({
    referenceId: `l${i}`,
    name: `Legend ${i}`,
    isVisible: i !== 1,
  }));
  const out = legendRows(legends);
  assert.equal(out.length, 5);
  assert.deepEqual(
    out.map((r) => r.id),
    ["legend-l0", "legend-l2", "legend-l3", "legend-l4", "legend-l5"],
  );
  assert.equal(out[0]?.href, "/legends/l0");
  assert.equal(out[0]?.hint, "Legend");
  assert.equal(legendRows([{ referenceId: "x", name: "No Flag" }]).length, 0, "missing isVisible counts as hidden");
});

test("parseLegendSearch reads data.legends and tolerates junk", () => {
  assert.deepEqual(
    parseLegendSearch({
      success: true,
      data: { query: "m", count: 1, legends: [{ referenceId: "a", name: "Paul Morphy", isVisible: true }] },
    }),
    [{ referenceId: "a", name: "Paul Morphy", isVisible: true }],
  );
  assert.deepEqual(parseLegendSearch({ error: "x" }), []);
  assert.deepEqual(parseLegendSearch(null), []);
  assert.deepEqual(parseLegendSearch({ data: { legends: [null, { name: 3 }] } }), []);
  assert.equal(legendSearchUrl(" morphy "), "/api/legends/search?name=morphy");
});

// Staging 2026-12-03 N1: Home, Train, Mistake Bank and Review join the palette with their destination flags.
test("Home, Train, Mistake Bank and Review rows: each only with its flag, in sidebar terms", () => {
  assert.deepEqual(
    rows().filter((r) => ["home", "train", "bank", "review"].includes(r.id)),
    [],
    "flags off: no dead links",
  );
  const on = rows({ flags: { home: true, train: true, weakness: true, "review-v3": true } });
  assert.deepEqual(on.filter((r) => r.group === "goto").map((r) => r.id), [
    "home",
    "play",
    "tournaments",
    "train",
    "bank",
    "legends",
    "openings",
    "weakness",
    "review",
    "profile",
    "membership",
  ]);
  const pick = (id: string) => on.find((r) => r.id === id);
  assert.deepEqual(pick("home"), { id: "home", group: "goto", title: "Home", hint: "G then H", href: "/home" });
  assert.deepEqual(pick("train"), { id: "train", group: "goto", title: "Train", hint: undefined, href: "/train" });
  assert.deepEqual(pick("bank"), { id: "bank", group: "goto", title: "Mistake Bank", hint: "G then M", href: "/train/bank" });
  assert.deepEqual(pick("review"), { id: "review", group: "goto", title: "Review", hint: "G then R", href: "/games" });
  assert.deepEqual(filterRows(on, "bank").map((r) => r.id), ["bank"]);
  assert.deepEqual(
    rows({ flags: { home: true } }).filter((r) => ["home", "train", "bank", "review"].includes(r.id)).map((r) => r.id),
    ["home"],
  );
});

// P6 (phase-06 plan §7.8, §12.4 lights-up): "Weakness Profile" (G then W) only with `train` and `weakness` on.
test("the Weakness Profile row: only with train and weakness on, after Openings, ?from=palette", () => {
  for (const flags of [undefined, { train: true }, { weakness: true }, { train: true, weakness: false }, { train: false, weakness: true }]) {
    assert.equal(rows({ flags }).some((r) => r.id === "weakness"), false, JSON.stringify(flags ?? {}));
  }
  const on = rows({ flags: { train: true, weakness: true } });
  const ids = on.map((r) => r.id);
  assert.equal(ids.indexOf("weakness"), ids.indexOf("openings") + 1);
  assert.deepEqual(on.find((r) => r.id === "weakness"), {
    id: "weakness",
    group: "goto",
    title: "Weakness Profile",
    hint: "G then W",
    href: "/train/weakness?from=palette",
  });
  assert.deepEqual(
    filterRows(on, "weakness").map((r) => r.id),
    ["weakness"],
  );
  assert.equal(rows({ flags: { train: true, weakness: true }, demo: true }).find((r) => r.id === "weakness")?.href, "#weakness");
});

// ── P7 Ask mode (phase-07 plan §4.4) ──
test("Ask: the row quotes the query, or the placeholder question while it is empty", () => {
  assert.equal(askRowLabel("why did I lose?"), "Ask the coach: “why did I lose?”");
  assert.equal(askRowLabel("   "), "Ask the coach: “Why did I lose my last game?”");
  assert.equal(askQuestion("  Explain the Philidor "), "Explain the Philidor");
  assert.equal(askQuestion(""), PALETTE_ASK_COPY.placeholderQuestion);
  assert.equal(PALETTE_ASK_PLACEHOLDER, "Search pages, legends, actions… or ask the coach");
  assert.equal(PALETTE_ASK_COPY.noMatch, "No pages or actions match. Ask the coach instead?");
});

test("Ask chips: CO-8's labels (max 4), else the static three", () => {
  assert.deepEqual(askChips(null), [...STATIC_ASK_CHIPS]);
  assert.deepEqual(askChips([]), [...STATIC_ASK_CHIPS], "a member with no analysed game gets the static chips");
  const live = ["Why did I lose my last game?", "Explain the Italian Game", "What was my best move this week?", "a", "b"].map((label) => ({ label }));
  assert.deepEqual(askChips(live), live.slice(0, 4).map((c) => c.label));
  assert.ok(!STATIC_ASK_CHIPS.includes("What should I study this week?"), "Phase 6's chip waits for the weakness profile");
});

test("Ask does not add palette rows (the Ask row is its own button, last)", () => {
  assert.ok(!buildPaletteRows({ me, isAdmin: true, theme: "light" }).some((r) => /coach/i.test(r.title)));
});
