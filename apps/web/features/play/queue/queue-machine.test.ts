// The queue's state machine, params and copy (phase-09 plan §4.2, §4.3, §5.5, §5.6, §7.3), and the bundle rule for the
// queue's client modules (no zod: contracts reach them as types only).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { queueEventFixtures, queueJoinOkFixture } from "@repo/contracts/socket/fixtures/queue";
import { QUEUE_JOIN_MIN_INTERVAL_MS } from "@repo/contracts/socket/queue";
import { GameCreateBody } from "@repo/contracts/http/games";
import { QUEUE_CONFIG_REAL } from "@repo/game-core/matchmaking/config";
import {
  announcement,
  boardLabel,
  clockText,
  colorWish,
  countdownTotalMs,
  demoModel,
  elapsedMs,
  errorTitle,
  fallbackTarget,
  hubHref,
  initialModel,
  JOIN_RATE_RETRY_MAX_MS,
  JOIN_SPACING_MS,
  matchRemainingMs,
  matchStateOf,
  parseQueueParams,
  positionDetail,
  positionShort,
  presetClock,
  QUEUE_COPY,
  QUEUE_STATES,
  queueHref,
  queueReducer,
  rangeText,
  ratingBucket,
  ringOffset,
  RING_CIRCUMFERENCE,
  tcLine,
  timeRow,
  wireColor,
  type QueueEvent,
  type QueueModel,
} from "./queue-machine";

const T = 1_800_000_000_000;
const ack = queueJoinOkFixture();
const ackStart = queueJoinOkFixture({ position: "start" });
const ev = queueEventFixtures();

const run = (events: QueueEvent[], from: QueueModel = initialModel()): QueueModel => events.reduce(queueReducer, from);
const ok = (a = ack, clientNow = T): QueueEvent => ({ type: "ack_ok", ack: a, clientNow, sentAt: clientNow - 120 });
const searching = () => run([ok()]);

describe("parseQueueParams", () => {
  it("reads tc, pos and color", () => {
    assert.deepEqual(parseQueueParams({ tc: "5+3", pos: "legend", color: "white" }), { tc: "5+3", pos: "legend", color: "white" });
    assert.deepEqual(parseQueueParams(new URLSearchParams("tc=15%2B10&pos=start&color=black")), { tc: "15+10", pos: "start", color: "black" });
  });
  it("accepts an unescaped + (it arrives as a space) and defaults pos and color", () => {
    assert.deepEqual(parseQueueParams(new URLSearchParams("tc=3+2")), { tc: "3+2", pos: "legend", color: "random" });
    assert.deepEqual(parseQueueParams({ tc: ["1+0", "5+3"] }), { tc: "1+0", pos: "legend", color: "random" });
  });
  it("refuses a missing or unknown preset and unknown pos or color", () => {
    assert.equal(parseQueueParams({}), null);
    assert.equal(parseQueueParams({ tc: "4+2" }), null);
    assert.equal(parseQueueParams({ tc: "5+3", pos: "shared" }), null);
    assert.equal(parseQueueParams({ tc: "5+3", color: "w" }), null);
    assert.equal(parseQueueParams({ tc: "<script>" }), null);
  });
  it("builds the queue and hub URLs (the + escaped)", () => {
    const p = { tc: "5+3", pos: "legend", color: "random" } as const;
    assert.equal(queueHref(p), "/play/online?tc=5%2B3&pos=legend&color=random");
    assert.equal(hubHref(p), "/play?tab=online&tc=5%2B3&pos=legend");
    assert.deepEqual(parseQueueParams(new URL(`https://x${queueHref(p)}`).searchParams), p);
    assert.equal(wireColor("white"), "w");
    assert.equal(wireColor("black"), "b");
    assert.equal(wireColor("random"), "random");
  });
});

describe("labels", () => {
  it("formats clocks, ranges and the time line", () => {
    assert.equal(clockText(7_400), "0:07");
    assert.equal(clockText(60_012), "1:00");
    assert.equal(clockText(-5), "0:00");
    assert.equal(clockText(725_000), "12:05");
    assert.equal(presetClock("5+3"), "5:00");
    assert.equal(presetClock("15+10"), "15:00");
    assert.equal(rangeText({ min: 1_084, max: 1_284, plusMinus: 100 }), "1084–1284 · ±100");
    assert.equal(tcLine("5+3"), "Blitz 5+3 · rated");
    assert.equal(tcLine("1+0"), "Bullet 1+0 · rated");
    assert.equal(tcLine("30+0", false), "Rapid 30+0 · casual");
    assert.equal(ratingBucket(1_184), 1_100);
    assert.equal(ratingBucket(99), 0);
  });
  it("describes the queued position", () => {
    assert.equal(positionShort(ack.preview), "Paris Opera, 1858");
    assert.equal(positionShort(null), "Standard start");
    assert.equal(positionShort({ ...ack.preview!, event: null, year: null }), ack.preview!.name);
    assert.equal(positionDetail(ack.preview!), "Paris Opera, 1858 · White to move after 9…b5");
    assert.equal(boardLabel(null, true), "Standard start position. Waiting for an opponent.");
    assert.match(boardLabel(ack.preview, false), /^Morphy vs .*, 1858, after 9…b5\. White to move\.$/);
    assert.equal(colorWish("white"), "You play White");
    assert.equal(colorWish("random"), "Colour picked at the match");
  });
});

describe("queueReducer", () => {
  it("initializing → searching on the ack, with the server clock offset", () => {
    const m = run([ok(ack, T)]);
    assert.equal(m.state, "searching");
    assert.equal(m.since, ack.joinedAt);
    assert.equal(m.join!.offsetMs, ack.serverNow - T);
    assert.equal(m.join!.ackMs, 120);
    // The eyebrow counts from joinedAt on the server's clock, whatever the client clock says.
    assert.equal(clockText(elapsedMs(m.join!, T + 7_000)), "0:07");
  });

  it("searching → widened on queue:status; the copy names the merge", () => {
    const m = run([ok(), { type: "status", range: ev["queue:status"].range, merged: true }]);
    assert.equal(m.state, "widened");
    assert.equal(rangeText(m.widened!.range), "984–1384 · ±200");
    assert.equal(timeRow(m, "5+3"), "Blitz · 5+3 or similar");
    assert.equal(
      announcement(m, "5+3"),
      "Still looking. We widened the range to ±200 so you get a game sooner. Other Blitz time controls can match you now.",
    );
    const unmerged = run([ok(), { type: "status", range: ev["queue:status"].range, merged: false }]);
    assert.equal(timeRow(unmerged, "5+3"), "Blitz 5+3 · rated");
    assert.equal(announcement(unmerged, "5+3"), "Still looking. We widened the range to ±200 so you get a game sooner.");
  });

  it("fix-r5 F14: queue:held says the wait is the opponent just played (not the range), with when it ends", () => {
    const held = ev["queue:held"];
    const m = run([ok(), { type: "held", until: held.until }]);
    assert.equal(m.state, "searching");
    assert.deepEqual(m.held, { until: held.until, seconds: null });
    assert.equal(announcement(m, "5+3"), "The only player waiting is the one you just played. You can be paired with them again soon, or with anyone new who joins.");
    // fix-r6 (staging A8: "in a few seconds" for a 22 s wait): the event's arrival time gives the real seconds.
    const offset = m.join!.offsetMs;
    const timed = run([ok(), { type: "held", until: held.until, clientNow: held.until - offset - 21_400 }]);
    assert.equal(timed.held?.seconds, 22);
    assert.equal(announcement(timed, "5+3"), "The only player waiting is the one you just played. You can be paired with them again in about 22 s, or with anyone new who joins.");
    assert.doesNotMatch(announcement(timed, "5+3"), /a few seconds/);
    assert.equal(QUEUE_COPY.heldBanner(12), "The only player waiting is the one you just played. You can be paired with them again in about 12 s, or with anyone new who joins.");
    const widened = run([ok(), { type: "held", until: held.until }, { type: "status", range: ev["queue:status"].range, merged: false }]);
    assert.equal(widened.state, "widened");
    assert.match(announcement(widened, "5+3"), /the one you just played/, "the widening never explains this wait");
    assert.equal(run([ok(), { type: "status", range: ev["queue:status"].range, merged: false }]).held, null);
    assert.equal(run([{ type: "held", until: held.until }]).held, null, "only while searching");
  });

  it("a resumed search past the widen time starts widened", () => {
    const wide = { min: 984, max: 1_384, plusMinus: 200 };
    const m = run([ok({ ...ack, serverNow: ack.widenAt + 1_000, range: wide })]);
    assert.equal(m.state, "widened");
    assert.equal(m.widened!.merged, false, "the fixture merges at 40 s");
    const merged = run([ok({ ...ack, serverNow: ack.mergeAt! + 1_000, range: wide })]);
    assert.equal(merged.widened!.merged, true);
  });

  it("a rejoin ack keeps widened and the original joinedAt (reconnect keeps the timer)", () => {
    const m1 = run([ok(), { type: "status", range: ev["queue:status"].range, merged: true }, { type: "restarting" }]);
    assert.equal(m1.restarting, true);
    const m2 = queueReducer(m1, ok(ack, T + 25_000));
    assert.equal(m2.state, "widened");
    assert.equal(m2.restarting, false);
    assert.equal(m2.since, ack.joinedAt);
    assert.equal(m2.widened!.merged, true);
  });

  it("offline keeps the search's since; back online rejoins as a new attempt", () => {
    const m = run([ok(), { type: "offline" }]);
    assert.equal(m.state, "offline");
    const back = queueReducer(m, { type: "online" });
    assert.equal(back.state, "initializing");
    assert.equal(back.attempt, 1);
    assert.equal(back.since, ack.joinedAt);
    assert.equal(queueReducer(searching(), { type: "online" }).state, "searching", "online outside offline is ignored");
  });

  it("maps ack errors to the error variants", () => {
    const inGame = run([{ type: "ack_error", code: "already_in_game", gameRef: "cm3p9q7m10005slzponline5k", clientNow: T }]);
    assert.deepEqual(inGame.error, { kind: "in_game", code: "already_in_game", gameRef: "cm3p9q7m10005slzponline5k" });
    assert.equal(errorTitle(inGame.error), "You Have a Game in Progress");
    const limited = run([{ type: "ack_error", code: "rate_limited", retryAfterMs: 272_000, clientNow: T }]);
    assert.deepEqual(limited.error, { kind: "rate_limited", code: "rate_limited", retryAt: T + 272_000 });
    assert.equal(QUEUE_COPY.rateLimitedBody(clockText(272_000)), "You aborted several games. You can queue again in 4:32.");
    assert.equal(run([{ type: "ack_error", code: "not_member", clientNow: T }]).error!.kind, "paywall");
    assert.equal(run([{ type: "ack_error", code: "invalid", clientNow: T }]).error!.kind, "default");
    assert.deepEqual(run([{ type: "ack_timeout" }]).error, { kind: "default", code: "timeout" });
    assert.deepEqual(run([{ type: "connect_failed" }]).error, { kind: "default", code: "connect" });
    assert.equal(errorTitle(run([{ type: "ack_timeout" }]).error), "Couldn’t Join Matchmaking");
    assert.equal(QUEUE_COPY.errorBody, "The game server didn’t answer. No game was started.");
  });

  it("connect_failed only ends initializing", () => {
    assert.equal(queueReducer(searching(), { type: "connect_failed" }).state, "searching");
  });

  it("queue:moved → error (moved) → Search Here Instead keeps since", () => {
    const moved = run([ok(), { type: "moved" }]);
    assert.equal(moved.state, "error");
    assert.equal(errorTitle(moved.error), "Searching in Another Tab");
    const again = queueReducer(moved, { type: "retry" });
    assert.equal(again.state, "initializing");
    assert.equal(again.since, ack.joinedAt);
    assert.equal(again.attempt, 1);
  });

  it("game:error internal (creation gave up) → error, a new search afterwards", () => {
    const m = run([ok(), { type: "creation_failed" }]);
    assert.deepEqual(m.error, { kind: "default", code: "internal" });
    assert.equal(m.since, null);
  });

  it("timeout → Try Again is a new search; Play Against Bot → creating → bot_failed → Try Again retries the bot", () => {
    const t = run([ok(), { type: "timeout", searchedMs: 60_012 }]);
    assert.equal(t.state, "timeout");
    assert.equal(QUEUE_COPY.timeoutEyebrow(clockText(t.searchedMs!)), "Searched for 1:00");
    const again = queueReducer(t, { type: "retry" });
    assert.equal(again.state, "initializing");
    assert.equal(again.since, null);
    const creating = queueReducer(t, { type: "bot_start" });
    assert.equal(creating.state, "creating");
    const failed = queueReducer(creating, { type: "bot_failed" });
    assert.equal(failed.state, "error");
    assert.equal(errorTitle(failed.error), "Couldn’t Start the Bot Game");
    assert.equal(queueReducer(failed, { type: "retry" }).state, "creating");
    assert.equal(queueReducer(searching(), { type: "bot_start" }).state, "searching", "no bot before the timeout");
    // fix-r11 item 3: a 429 on the bot's create keeps its wait (the card counts it down; Try Again after it).
    const limited = queueReducer(creating, { type: "bot_failed", detail: "429:rate_limited", retryAt: 123_000 });
    assert.equal(limited.error?.code, "rate_limited");
    assert.equal(limited.error?.retryAt, 123_000);
    assert.equal(queueReducer(limited, { type: "retry" }).state, "creating");
  });

  it("timeout copy drops the preset after a merged search", () => {
    assert.equal(
      QUEUE_COPY.timeoutBody("blitz", "5+3", false),
      "Nobody near your rating is queuing for Blitz 5+3 right now. Play the same position against the engine, or try again.",
    );
    assert.equal(
      QUEUE_COPY.timeoutBody("blitz", "5+3", true),
      "Nobody near your rating is queuing for Blitz right now. Play the same position against the engine, or try again.",
    );
  });

  it("cancel from the searching states, the error and the timeout; never from matched or creating", () => {
    for (const from of [initialModel(), searching(), run([ok(), { type: "moved" }]), run([ok(), { type: "timeout", searchedMs: 1 }])]) {
      const c = queueReducer(from, { type: "cancel" });
      assert.equal(c.state, "cancelling");
      assert.equal(c.cancelledFrom, from.state);
    }
    const matched = run([ok(), { type: "matched", event: ev["queue:matched"], clientNow: T }]);
    assert.equal(queueReducer(matched, { type: "cancel" }).state, "matched");
  });

  it("queue:matched wins over cancelling (the game exists: leaving would be a no-show) and is applied once", () => {
    const m = run([ok(), { type: "cancel" }, { type: "matched", event: ev["queue:matched"], clientNow: T }]);
    assert.equal(m.state, "matched");
    const again = queueReducer(m, { type: "matched", event: { ...ev["queue:matched"], gameRef: "cm3p9q7m10005slzponline9z" }, clientNow: T + 5 });
    assert.equal(again.match!.gameRef, ev["queue:matched"].gameRef);
  });

  it("a tab whose search moved away ignores the match (the other tab plays it)", () => {
    const moved = run([ok(), { type: "moved" }, { type: "matched", event: ev["queue:matched"], clientNow: T }]);
    assert.equal(moved.state, "error");
    assert.equal(moved.match, null);
  });

  it("stale events after leaving the search are ignored", () => {
    const t = run([ok(), { type: "timeout", searchedMs: 6_000 }]);
    for (const e of [ok(), { type: "status", range: ev["queue:status"].range, merged: true }, { type: "moved" }, { type: "ack_timeout" }] as QueueEvent[]) {
      assert.equal(queueReducer(t, e).state, "timeout");
    }
  });
});

describe("match found", () => {
  const m = run([ok(), { type: "matched", event: ev["queue:matched"], clientNow: T }]).match!;
  it("counts down from the server's startsAt", () => {
    assert.equal(countdownTotalMs(m), 3_000);
    assert.equal(matchRemainingMs(m, T), 3_000);
    assert.equal(matchRemainingMs(m, T + 2_100), 900);
    assert.equal(Math.ceil(matchRemainingMs(m, T + 2_100) / 1000), 1);
    assert.equal(matchStateOf(matchRemainingMs(m, T + 1_000)), "countdown");
    assert.equal(matchStateOf(matchRemainingMs(m, T + 3_000)), "ready");
  });
  it("draws the ring from full to empty", () => {
    assert.equal(ringOffset(3_000, 3_000), 0);
    assert.equal(ringOffset(0, 3_000), RING_CIRCUMFERENCE);
    assert.equal(ringOffset(1_500, 3_000), 47.13);
  });
  it("announces once with the study length", () => {
    const withStudy = run([ok(), { type: "matched", event: ev["queue:matched"], clientNow: T }]);
    assert.equal(announcement(withStudy, "5+3"), "Match found. Study phase starts in 3 seconds.");
    const standard = run([ok(ackStart), { type: "matched", event: ev["queue:matched"], clientNow: T }]);
    assert.equal(announcement(standard, "5+3"), "Match found. The game starts in 3 seconds.");
  });
});

describe("demoModel", () => {
  it("reaches every queue state and both match states from the contract fixtures", () => {
    for (const state of QUEUE_STATES) {
      const m = demoModel({ state, ack, now: T, matched: ev["queue:matched"] });
      assert.equal(m.state, state, state);
    }
    for (const variant of ["in_game", "rate_limited", "moved"] as const) {
      const m = demoModel({ state: "error", variant, ack, now: T, matched: ev["queue:matched"] });
      assert.equal(m.error!.kind, variant);
    }
    const matched = demoModel({ state: "matched", ack, now: T, matched: ev["queue:matched"] });
    assert.equal(matched.state, "matched");
  });
});

describe("fallbackTarget (Play Against Bot)", () => {
  it("builds a POST /api/games body the route accepts, from the standard start and from a legend position", () => {
    for (const rating of [300, 1_184, 1_500, 2_600]) {
      for (const color of ["white", "random", "black"] as const) {
        const start = fallbackTarget({ params: { tc: "3+2", pos: "start", color }, rating, legendSlug: null, random: () => 0.7 });
        assert.equal(start.kind, "create");
        if (start.kind !== "create") continue;
        const parsed = GameCreateBody.safeParse(start.body);
        assert.ok(parsed.success, `${rating} ${color}: ${JSON.stringify(start.body)} ${JSON.stringify(parsed.error?.issues)}`);
        assert.deepEqual(start.body.start, { kind: "initial" });
        assert.deepEqual(start.body.tc, { initialSeconds: 180, incrementSeconds: 2 });
        assert.equal(start.body.color, color === "white" ? "w" : color === "black" ? "b" : "b");
      }
    }
    const legend = fallbackTarget({ params: { tc: "5+3", pos: "legend", color: "white" }, rating: 1_184, legendSlug: "cm1a7rt0q0002ls8d9x0k4vze" });
    assert.equal(legend.kind, "create");
    if (legend.kind === "create") {
      assert.ok(GameCreateBody.safeParse(legend.body).success, JSON.stringify(legend.body));
      assert.deepEqual(legend.body.start, { kind: "position", positionRef: "cm1a7rt0q0002ls8d9x0k4vze" });
      assert.equal(legend.body.botElo, 1_200);
    }
  });
});

describe("constants mirrored from the contracts", () => {
  it("the join spacing and the silent-retry window equal the server's join rate", () => {
    assert.equal(JOIN_SPACING_MS, QUEUE_JOIN_MIN_INTERVAL_MS);
    assert.equal(JOIN_RATE_RETRY_MAX_MS, QUEUE_JOIN_MIN_INTERVAL_MS);
    assert.equal(QUEUE_CONFIG_REAL.JOIN_RATE.windowMs, QUEUE_JOIN_MIN_INTERVAL_MS);
  });
});

describe("bundle rule", () => {
  it("the queue's client modules import contracts as types only (zod stays out of the bundle)", () => {
    const dir = path.dirname(fileURLToPath(import.meta.url));
    const files = readdirSync(dir).filter((f) => /\.(ts|tsx)$/.test(f) && !f.endsWith(".test.ts"));
    assert.ok(files.length >= 7, files.join(","));
    for (const f of files) {
      const src = readFileSync(path.join(dir, f), "utf8");
      for (const line of src.split("\n")) {
        if (!/from "@repo\/contracts\//.test(line)) continue;
        assert.match(line, /^import type /, `${f}: ${line}`);
      }
      assert.doesNotMatch(src, /from "zod"/, f);
    }
  });
});
