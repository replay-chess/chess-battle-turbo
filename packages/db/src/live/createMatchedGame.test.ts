// createMatchedGame's statement as text and its derived values (phase-09 plan 8.2.7). The statement against Postgres
// (one statement, both rows, the pair cap, idempotent retry) is test/m9.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { INITIAL_FEN } from "../games/derive";
import { parseGameMeta } from "../json/game-meta";
import { LIVE_GAME_LOCK_CLASS, PAIR_RATED_CAP_PER_DAY, createMatchedGameSql, liveGameLockSql, resolveMatchedGame, type CreateMatchedGameInput } from "./createMatchedGame";

const startsAt = new Date("2026-11-18T09:00:03.000Z");
const input: CreateMatchedGameInput = {
  ref: "cmatchedgame0000000000001",
  white: { userId: 11n, name: "martin_k", rating: 1184.4 },
  black: { userId: 12n, name: "ana", rating: 1201.6 },
  initialSeconds: 300,
  incrementSeconds: 3,
  startingFen: INITIAL_FEN,
  ratedEligible: true,
  startsAt,
  joinDeadline: new Date(startsAt.getTime() + 15_000),
};

describe("createMatchedGame (plan 8.2.7)", () => {
  it("is one WITH statement: the h2h cap, the games insert ON CONFLICT DO NOTHING, both game_players rows", () => {
    const { sql, ref } = createMatchedGameSql(input);
    assert.equal(ref, input.ref);
    const text = sql.text;
    assert.equal(text.split(";").length, 1);
    assert.match(text, /^\s*WITH lk AS \(/);
    // FIX-3: the members' live-game locks (try, never wait) and the busy check gate the insert.
    assert.match(text, /pg_try_advisory_xact_lock\(\$\d+::int, \(\$\d+::bigint % 2147483647\)::int\)\s+AND pg_try_advisory_xact_lock/);
    assert.match(text, /busy AS \(\s*SELECT g\."referenceId" AS ref/);
    assert.match(text, /g\.status = 'IN_PROGRESS' AND g\.mode IN \('ONLINE', 'FRIEND', 'TOURNAMENT'\)/);
    assert.match(text, /g\."referenceId" <> \$\d+/);
    assert.match(text, /WHERE \(SELECT ok FROM lk\) AND NOT EXISTS \(SELECT 1 FROM busy\)\s+ON CONFLICT/);
    assert.ok(sql.values.includes(LIVE_GAME_LOCK_CLASS));
    assert.match(text, /"opponentUserId" = \$\d+::bigint AND rated\s+AND result IN \('WIN', 'LOSS', 'DRAW'\)/);
    assert.match(text, /"endedAt" > \(now\(\) AT TIME ZONE 'UTC'\) - interval '24 hours'/);
    assert.match(text, /AND \(SELECT n FROM cap\) < \$\d+::int/);
    assert.match(text, /ON CONFLICT \("referenceId"\) DO NOTHING/);
    assert.match(text, /INSERT INTO game_players/);
    assert.ok(!/[^(]now\(\)[^ ]/.test(text.replace(/\(now\(\) AT TIME ZONE 'UTC'\)/g, "")), "only the UTC form of now()");
    assert.ok(sql.values.includes(PAIR_RATED_CAP_PER_DAY));
    assert.ok(text.includes('"updatedAt"'), "explicit updatedAt");
  });

  it("derives the time class, study seconds, start ply and the queue meta (source, notBefore)", () => {
    const r = resolveMatchedGame(input);
    assert.equal(r.timeClass, "BLITZ");
    assert.equal(r.studySeconds, 0);
    assert.equal(r.startPly, 0);
    assert.equal(r.white.rating, 1184);
    assert.equal(r.black.rating, 1202);
    assert.equal(r.meta.source, "queue");
    assert.equal(r.meta.notBefore, startsAt.getTime());
    assert.deepEqual(parseGameMeta(JSON.parse(JSON.stringify(r.meta))), r.meta);
    const legend = resolveMatchedGame({
      ...input,
      startingFen: "r1b1kb1r/p4ppp/2p2n2/1B2p1B1/4P3/1Q6/PPP2PPP/2KR3R b kq - 0 11",
      meta: { v: 1, header: "Opera Game · 1858", prefixSan: ["e4", "e5"], prefixStartMoveNo: 1, position: null },
      initialSeconds: 60,
      incrementSeconds: 0,
    });
    assert.equal(legend.studySeconds, 30);
    assert.equal(legend.startPly, 21);
    assert.equal(legend.timeClass, "BULLET");
    assert.equal(legend.meta.header, "Opera Game · 1858");
    assert.equal(resolveMatchedGame({ ...input, initialSeconds: 1800, incrementSeconds: 0 }).timeClass, "CLASSICAL");
  });

  it("refuses the same member twice and a join deadline before the start", () => {
    assert.throws(() => resolveMatchedGame({ ...input, black: { ...input.black, userId: 11n } }), /both sides/);
    assert.throws(() => resolveMatchedGame({ ...input, joinDeadline: new Date(startsAt.getTime() - 1) }), /deadline/);
    assert.throws(() => resolveMatchedGame({ ...input, white: { ...input.white, rating: Number.NaN } }), /rating/);
  });
});

describe("liveGameLockSql (FIX-3)", () => {
  it("takes blocking locks in ascending id order, once per member", () => {
    const sql = liveGameLockSql([9n, 3n, 9n]);
    assert.equal((sql.text.match(/pg_advisory_xact_lock\(/g) ?? []).length, 2);
    assert.ok(!/pg_try_/.test(sql.text), "the accept waits for a running creation");
    const ids = sql.values.filter((v) => typeof v === "bigint");
    assert.deepEqual(ids, [3n, 9n]);
    assert.ok(sql.values.includes(LIVE_GAME_LOCK_CLASS));
    assert.throws(() => liveGameLockSql([]));
  });
});
