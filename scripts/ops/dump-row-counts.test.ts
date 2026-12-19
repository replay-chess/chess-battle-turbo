// The restore drill's dump row counter (verify-1 correctness F1). The input is the shape `pg_restore --data-only
// --file=-` writes (pg_dump 17); the end-to-end path on a real archive is restore-drill.int.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { countCopyRows } from "./dump-row-counts";

const SAMPLE = [
  "--",
  "-- PostgreSQL database dump",
  "--",
  "SET statement_timeout = 0;",
  "COPY public._prisma_migrations (id, checksum, finished_at, migration_name) FROM stdin;",
  "a1\tc1\t2026-12-01 00:00:00\t20240101000000_init",
  "\\.",
  "COPY public.users (id, \"referenceId\", email, bio) FROM stdin;",
  "1\tcaaaa\ta@example.test\tline one\\nline two (escaped newline: still one row)",
  "2\tcbbbb\tb@example.test\t\\N",
  "3\tcccc\tc@example.test\tCOPY public.fake (x) FROM stdin; inside a value",
  "\\.",
  "COPY public.rate_limit_windows (key, count) FROM stdin;",
  "\\.",
  'COPY public."Weird""Name" (id) FROM stdin;',
  "7",
  "\\.",
  "COPY audit.events (id) FROM stdin;",
  "1",
  "2",
  "\\.",
  "SELECT pg_catalog.setval('public.users_id_seq', 3, true);",
];

test("counts one row per data line of each public COPY block, empty tables included", () => {
  assert.deepEqual(countCopyRows(SAMPLE), { _prisma_migrations: 1, users: 3, rate_limit_windows: 0, 'Weird"Name': 1 });
});

test("a truncated archive (a block without its terminator) is an error, not a smaller count", () => {
  assert.throws(() => countCopyRows(SAMPLE.slice(0, 10)), /ends inside a COPY block/);
});

test("no COPY block at all gives an empty result", () => {
  assert.deepEqual(countCopyRows(["--", "SET x = 1;"]), {});
});
