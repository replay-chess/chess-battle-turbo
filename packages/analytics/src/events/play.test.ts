// Play hub, queue, challenge, shared-position and rating events (phase-09 plan §10.1, §10.2): every event registered
// once, closed property sets (extra keys refused), no FEN/PGN/note/name/email/code in any property, `code_hash` only,
// and the enums it repeats stay equal to the wire contracts (drift guard: analytics has no runtime dependency on them).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { CONFLICT_REASONS } from "../../../contracts/src/http/codes";
import { BOT_STRENGTHS, PLAY_TABS as WIRE_TABS, TC_PRESET_KEYS } from "../../../contracts/src/http/preferences";
import { EVENTS, parseEvent } from "../index";
import { FORBIDDEN_PROPERTY_NAMES, findPii } from "../pii";
import {
  CODE_HASH,
  PLAY_BOT_STRENGTHS,
  PLAY_TABS,
  PLAY_TC_PRESETS,
  playClientEvents,
  playEvents,
  playServerEvents,
  QUEUE_ERROR_CODES,
  ratingBucket,
} from "./play";

const hash8 = (code: string) => createHash("sha256").update(code).digest("hex").slice(0, 8);

describe("play events", () => {
  it("registers every §10.1 client event and every §10.2 server event exactly once", () => {
    const client = [
      "play_hub_viewed", "play_tab_changed", "legend_search", "play_cta_clicked", "play_create_failed", "bot_strength_changed",
      "queue_joined", "queue_widened", "queue_cancelled", "queue_timeout", "queue_fallback_bot", "queue_error",
      "match_found_viewed", "match_go_clicked_early", "challenge_created", "challenge_link_copied", "challenge_shared",
      "challenge_cancelled", "challenge_expired_seen", "challenge_viewed", "challenge_accept_clicked", "challenge_declined",
      "challenge_signin_clicked", "challenge_trial_clicked", "challenge_watch_clicked", "shared_position_created",
      "shared_position_viewed", "shared_position_play", "shared_position_revoked",
    ];
    const server = ["queue_matched", "queue_no_show", "game_created", "challenge_accepted", "rating_changed", "play_hub_rendered", "ratings_repaired",
      // fix-r28
      "queue_joined_server", "queue_left_server", "challenge_created_server", "challenge_link_accepted"];
    assert.deepEqual(Object.keys(playClientEvents).sort(), [...client].sort());
    assert.deepEqual(Object.keys(playServerEvents).sort(), [...server].sort());
    assert.deepEqual(Object.keys(playEvents).sort(), [...client, ...server].sort());
    for (const name of [...client, ...server]) assert.ok(name in EVENTS, `${name} is in the registry`);
  });

  it("the enums it repeats equal the wire contracts", () => {
    assert.deepEqual([...PLAY_TC_PRESETS], [...TC_PRESET_KEYS]);
    assert.deepEqual([...PLAY_TABS], [...WIRE_TABS]);
    assert.deepEqual([...PLAY_BOT_STRENGTHS], [...BOT_STRENGTHS]);
    assert.ok((CONFLICT_REASONS as readonly string[]).includes("already_in_game"), "queue_error shares the HTTP reason's name");
    assert.ok(QUEUE_ERROR_CODES.includes("already_in_game"));
  });

  it("accepts the documented shapes and refuses extra keys", () => {
    const cta = { tab: "bot", tc: "5+3", pool: "blitz", color: "random", position_mode: "legend", strength: 1200, rated: null, position_slug: "cm3k9xpos0001slzpopera00a" };
    assert.ok(playClientEvents.play_cta_clicked.safeParse(cta).success);
    assert.ok(playClientEvents.play_cta_clicked.safeParse({ ...cta, device: "ipad_p", member_state: "trial" }).success, "common props");
    assert.equal(playClientEvents.play_cta_clicked.safeParse({ ...cta, fen: "8/8/8/8/8/8/8/8 w - - 0 1" }).success, false);
    assert.equal(playClientEvents.play_cta_clicked.safeParse({ ...cta, strength: 1000 }).success, false, "slider stops only");
    assert.equal(playClientEvents.play_cta_clicked.safeParse({ ...cta, position_slug: "Opera Game" }).success, false);
    const joined = { pool: "blitz", tc: "5+3", position_mode: "legend", color: "random", rating_bucket: 1100, provisional: true, ack_ms: 84 };
    assert.ok(playClientEvents.queue_joined.safeParse(joined).success);
    assert.equal(playClientEvents.queue_joined.safeParse({ ...joined, rating_bucket: 1184 }).success, false, "100-wide buckets");
    assert.equal(playClientEvents.queue_joined.safeParse({ ...joined, tc: "4+2" }).success, false);
    assert.ok(playClientEvents.queue_error.safeParse({ code: "moved" }).success);
    assert.equal(playClientEvents.queue_error.safeParse({ code: "Server down!" }).success, false);
    assert.ok(playClientEvents.legend_search.safeParse({ q_len: 3, results: 2, mode: "local" }).success);
    assert.equal(playClientEvents.legend_search.safeParse({ q: "kasp", results: 2, mode: "local" }).success, false, "never the query");
    assert.ok(playServerEvents.rating_changed.safeParse({ pool: "blitz", delta: -8, before_bucket: 1100, provisional: false, games: 23 }).success);
    assert.ok(playServerEvents.queue_matched.safeParse({ pool: "bullet", tc: "1+0", position_mode: "start", wait_ms_a: 4_210, wait_ms_b: 812, rating_gap: 37, widened: false, rated: true }).success);
    assert.ok(playServerEvents.game_created.safeParse({ mode: "friend", rated: false, pool: null, source: "challenge" }).success);
    assert.ok(playServerEvents.challenge_accepted.safeParse({ ms_since_created: 61_000, rated: true, start_from: "legend", signed_up_from_link: true }).success);
    assert.equal(playServerEvents.play_hub_rendered.safeParse({ tab: "online", has_live_game: true, game_ref: "cm3p9" }).success, false, "no ref");
  });

  it("challenge events carry code_hash (8 hex of sha256), never the code", () => {
    const h = hash8("8KQ2XM7P");
    assert.ok(CODE_HASH.safeParse(h).success);
    for (const name of ["challenge_accept_clicked", "challenge_declined", "challenge_signin_clicked", "challenge_trial_clicked", "challenge_watch_clicked"] as const) {
      assert.ok(playClientEvents[name].safeParse({ code_hash: h }).success, name);
      assert.equal(playClientEvents[name].safeParse({ code_hash: "8KQ2XM7P" }).success, false, `${name}: the raw code`);
      assert.equal(playClientEvents[name].safeParse({ code_hash: h, code: "8KQ2XM7P" }).success, false, `${name}: extra code`);
    }
    assert.ok(playClientEvents.challenge_viewed.safeParse({ signed_in: false, member: false, state: "logged_out", code_hash: h }).success);
    assert.equal(playClientEvents.challenge_viewed.safeParse({ signed_in: false, member: false, state: "joining", code_hash: h }).success, false, "joining is transient, never a view state");
  });

  it("no property invites free text or personal data, and valid values carry no PII", () => {
    for (const [name, schema] of Object.entries(playEvents)) {
      for (const key of Object.keys(schema.shape)) {
        assert.ok(!(FORBIDDEN_PROPERTY_NAMES as readonly string[]).includes(key.toLowerCase()), `${name}.${key}`);
        assert.equal(/^(note|email|username|display_name|ref|game_ref|share_code|challenge_code)$/.test(key), false, `${name}.${key}`);
      }
    }
    assert.deepEqual(findPii({ tab: "friend", tc: "5+3", code_hash: hash8("8KQ2XM7P"), position_slug: "morphy-vs-duke" }), []);
    assert.deepEqual(parseEvent("shared_position_viewed", { signed_in: true, member: true, is_owner: true, state: "owner", app_env: "test", $lib: "web" }), { ok: true });
  });

  it("ratingBucket floors to 100 and clamps", () => {
    assert.equal(ratingBucket(1184), 1100);
    assert.equal(ratingBucket(1199.9), 1100);
    assert.equal(ratingBucket(1200), 1200);
    assert.equal(ratingBucket(-5), 0);
    assert.equal(ratingBucket(5_000), 4_000);
  });
});
