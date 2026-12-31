// fix-r14 item 2 (staging 0492a43f: friend game cmxuczqh… joined on 19 Dec and never connected to was still IN_PROGRESS
// on 23 Dec). The sweep ran only at boot (where the restore had just put every game of the last 2 h in memory, so it
// skipped them) and after an unrelated finish. The stale clock: after every sweep one query for the next due time of a
// game this process does not hold, one timer then, no timer when nothing is open; a game that leaves memory unfinished
// or a friend game started on the web arms it without a query.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createOutboxPersistence } from "../src/persist/outbox";
import { createMemoryMetrics, SILENT_LOGGER } from "../src/ports";

type Sql = { strings: readonly string[]; values: unknown[] };

function fakeDb(dueOf: () => Date | null) {
  const log: string[] = [];
  const db = {
    async $queryRaw(sql: Sql) {
      const text = sql.strings.join("?");
      if (text.includes("AS due")) {
        log.push("due");
        return [{ due: dueOf() }];
      }
      if (text.includes("SELECT id, \"referenceId\" AS ref, \"plyCount\"")) {
        log.push("sweep");
        return [];
      }
      log.push("other");
      return [];
    },
    async $executeRaw() {
      return 0;
    },
    async $disconnect() {},
  };
  return { db, log };
}

function persistenceWith(fake: ReturnType<typeof fakeDb>, liveRefs: () => string[] = () => []) {
  return createOutboxPersistence({
    db: fake.db as unknown as Parameters<typeof createOutboxPersistence>[0]["db"],
    journal: null,
    timing: { checkpointPlies: 10, checkpointMaxAgeMs: 60_000 },
    now: Date.now,
    log: SILENT_LOGGER,
    metrics: createMemoryMetrics(),
    liveRefs,
    staleClockMinGapMs: 50,
    staleClockSlackMs: 0,
  });
}

const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("after a sweep the clock is armed at the next due game and sweeps again then, with no other trigger", async () => {
  let due: Date | null = new Date(Date.now() + 150);
  const fake = fakeDb(() => due);
  const p = persistenceWith(fake);
  try {
    await p.staleSweep(true);
    assert.deepEqual(fake.log, ["sweep", "due"]);
    const at = p.staleClockAt();
    assert.ok(at !== null && Math.abs(at - due!.getTime()) < 20, "armed at the due time");
    due = null; // the second sweep ended it: nothing open any more
    await settle(400);
    assert.deepEqual(fake.log, ["sweep", "due", "sweep", "due"], "the timer swept by itself, then read the next due");
    assert.equal(p.staleClockAt(), null, "nothing open: no timer (the database can sleep)");
  } finally {
    p.stop();
  }
});

test("nothing open: no timer; a game left memory unfinished or a web-started friend game arms it without a query", async () => {
  const fake = fakeDb(() => null);
  const p = persistenceWith(fake);
  try {
    await p.staleSweep(true);
    assert.equal(p.staleClockAt(), null);
    const before = fake.log.length;
    const soon = Date.now() + 120;
    p.staleWatch?.(soon);
    assert.equal(fake.log.length, before, "arming is memory only");
    assert.ok(Math.abs((p.staleClockAt() ?? 0) - soon) < 20);
    // A later watch never postpones an earlier one; an earlier one replaces it.
    p.staleWatch?.(soon + 60_000);
    assert.ok(Math.abs((p.staleClockAt() ?? 0) - soon) < 20);
    await settle(350);
    assert.deepEqual(fake.log.slice(before), ["sweep", "due"]);
    // The default watch (a web-started friend game) looks 30 min ahead.
    p.staleWatch?.();
    const at = p.staleClockAt() ?? 0;
    assert.ok(at - Date.now() > 29 * 60_000 && at - Date.now() < 31 * 60_000, `30 min ahead, got ${at - Date.now()} ms`);
  } finally {
    p.stop();
  }
});

test("a due time in the past (a game that could not be swept) is retried after the minimum gap, never in a loop", async () => {
  const fake = fakeDb(() => new Date(Date.now() - 60_000));
  const p = persistenceWith(fake);
  try {
    await p.staleSweep(true);
    await settle(30);
    assert.equal(fake.log.filter((l) => l === "sweep").length, 1, "not before the gap");
    await settle(200);
    const sweeps = fake.log.filter((l) => l === "sweep").length;
    assert.ok(sweeps >= 2 && sweeps <= 6, `about one sweep per 50 ms gap, got ${sweeps}`);
  } finally {
    p.stop();
  }
});

test("the next-due query skips the games held in memory", async () => {
  const seen: unknown[][] = [];
  const db = {
    async $queryRaw(sql: Sql) {
      if (sql.strings.join("?").includes("AS due")) seen.push(sql.values);
      return [];
    },
    async $executeRaw() {
      return 0;
    },
    async $disconnect() {},
  };
  const p = persistenceWith({ db, log: [] } as unknown as ReturnType<typeof fakeDb>, () => ["cheld000000000000000000001"]);
  try {
    await p.staleSweep(true);
    assert.ok(seen.length === 1 && JSON.stringify(seen[0]).includes("cheld000000000000000000001"));
  } finally {
    p.stop();
  }
});
