// Catalogue-slug properties and the PII guard (fix-b 2026-12-04; staging 8-9-11 after-run: play-hub.spec forbade the
// typed "Kasparov" and flagged `legend_practice_started props.slug "kasparov-topalov-1999"`, the base red
// telemetry.spec forbade "morphy" and flagged `learn_lesson_slot_shown props.slug "morphy-opera-game"`).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { catalogSlugKeysOf, findPii, slugOf } from "./index";

describe("catalogue-slug properties", () => {
  it("the registry marks the published-catalogue slugs of the Learn, Play and game events", () => {
    for (const [event, key] of [
      ["legend_practice_started", "slug"],
      ["legend_practice_completed", "slug"],
      ["learn_lesson_slot_shown", "slug"],
      ["opening_viewed", "slug"],
      ["bot_game_started", "slug"],
      ["play_cta_clicked", "position_slug"],
    ] as const) {
      assert.ok(catalogSlugKeysOf(event).has(key), `${event}.${key}`);
    }
    assert.equal(catalogSlugKeysOf("bot_game_started").has("color"), false);
    assert.equal(catalogSlugKeysOf("shell_palette_opened").size, 0);
    assert.equal(catalogSlugKeysOf("not_an_event").size, 0);
  });

  it("typed text inside a catalogue slug is not a finding; typed text sent as the slug is", () => {
    const keys = catalogSlugKeysOf("legend_practice_started");
    assert.deepEqual(findPii({ slug: "kasparov-topalov-1999" }, ["Kasparov"], "props", keys), []);
    assert.deepEqual(findPii({ slug: "morphy-opera-game" }, ["morphy"], "props", catalogSlugKeysOf("learn_lesson_slot_shown")), []);
    assert.equal(findPii({ slug: "kasparov" }, ["Kasparov"], "props", keys)[0]?.kind, "forbidden");
    assert.equal(findPii({ slug: "garry-kasparov" }, ["Garry Kasparov"], "props", keys)[0]?.kind, "forbidden");
  });

  it("only declared slug keys are exempt from substring matching, and the patterns still apply to them", () => {
    const keys = catalogSlugKeysOf("legend_practice_started");
    assert.equal(findPii({ entry: "kasparov-topalov-1999" }, ["Kasparov"], "props", keys)[0]?.kind, "forbidden");
    assert.equal(findPii({ slug: "kasparov-topalov-1999" }, ["Kasparov"])[0]?.kind, "forbidden", "no keys: the old rule");
    assert.equal(findPii({ slug: "a@b.co" }, [], "props", keys)[0]?.kind, "email");
    assert.equal(findPii({ nested: { slug: "kasparov-topalov-1999" } }, ["Kasparov"], "props", keys)[0]?.kind, "forbidden");
  });

  it("slugOf folds case, accents and separators", () => {
    assert.equal(slugOf("José Raúl  Capablanca!"), "jose-raul-capablanca");
    assert.equal(slugOf("  zzz "), "zzz");
  });
});
