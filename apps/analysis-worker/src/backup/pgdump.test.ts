// The pipeline's pure parts (phase-13 plan §8.6): the TOC parser and check, the libpq environment of a URL (no
// password on argv), the low-priority prefix and the child env (nothing of the worker's own). The stream itself runs
// against Postgres and the S3 fake in pgdump.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { baseChildEnv, lowPriorityPrefix, missingTables, parseToc, pgEnvFromUrl, PG_DUMP_FLAGS, versionArgv } from "./pgdump";

const TOC = `;
; Archive created at 2026-12-16 21:00:03 UTC
;     dbname: replay
;     TOC Entries: 9
;
; Selected TOC Entries:
;
215; 1259 16386 TABLE public users replay
216; 1259 16390 TABLE public games replay
217; 1259 16400 TABLE public _prisma_migrations replay
3478; 0 16386 TABLE DATA public users replay
3479; 0 16390 TABLE DATA public games replay
3480; 0 16400 TABLE DATA public _prisma_migrations replay
3290; 2606 16420 CONSTRAINT public users users_pkey replay
3291; 1259 16421 INDEX public games_created_idx replay
3292; 0 0 SEQUENCE SET public users_id_seq replay
`;

describe("TOC", () => {
  it("counts entries and the TABLE DATA tables", () => {
    const toc = parseToc(TOC);
    assert.equal(toc.entries, 9);
    assert.deepEqual([...toc.tableData].sort(), ["public._prisma_migrations", "public.games", "public.users"]);
  });

  it("a table without TABLE DATA is missing", () => {
    const toc = parseToc(TOC);
    assert.deepEqual(missingTables(toc, ["users", "games", "_prisma_migrations"]), []);
    assert.deepEqual(missingTables(toc, ["users", "games", "mistakes"]), ["mistakes"]);
    assert.deepEqual(missingTables(parseToc(""), ["users"]), ["users"]);
  });

  it("pg_dump runs custom format, compression 6, no owner, no privileges, the public schema", () => {
    assert.deepEqual([...PG_DUMP_FLAGS], ["--format=custom", "--compress=6", "--no-owner", "--no-privileges", "--schema=public"]);
  });

  it("--version goes right after the pg_dump binary (a wrapper's extra flags dropped)", () => {
    assert.deepEqual(versionArgv(["pg_dump"]), ["pg_dump", "--version"]);
    assert.deepEqual(versionArgv(["/usr/lib/postgresql/17/bin/pg_dump", "--exclude-table-data=x"]), ["/usr/lib/postgresql/17/bin/pg_dump", "--version"]);
    assert.deepEqual(versionArgv(["docker", "exec", "-i", "c", "pg_dump", "--no-sync"]), ["docker", "exec", "-i", "c", "pg_dump", "--version"]);
  });
});

describe("child processes", () => {
  it("the URL becomes PG* variables; the password never on argv", () => {
    const remote = new URL("postgresql://ep-calm-1.us-east-1.aws.neon.tech:5433/neondb?sslmode=require&channel_binding=require");
    remote.username = "replay_backup";
    remote.password = "p@ss"; // a made-up test value
    const env = pgEnvFromUrl(remote.toString());
    assert.deepEqual(env, {
      PGHOST: "ep-calm-1.us-east-1.aws.neon.tech",
      PGPORT: "5433",
      PGUSER: "replay_backup",
      PGPASSWORD: "p@ss",
      PGDATABASE: "neondb",
      PGAPPNAME: "replay-backup",
      PGCONNECT_TIMEOUT: "15",
      PGSSLMODE: "require",
      PGCHANNELBINDING: "require",
    });
    assert.equal(pgEnvFromUrl("postgres://u@127.0.0.1/db").PGPORT, "5432");
    assert.throws(() => pgEnvFromUrl("not a url"), /does not parse/);
  });

  it("nice 19 and ionice -c3 only where the binaries exist", () => {
    assert.deepEqual(lowPriorityPrefix(() => true), ["nice", "-n", "19", "ionice", "-c3"]);
    assert.deepEqual(lowPriorityPrefix((b) => b === "nice"), ["nice", "-n", "19"]);
    assert.deepEqual(lowPriorityPrefix(() => false), []);
  });

  it("the child env passes PATH and the docker client's names, never the worker's secrets", () => {
    const env = baseChildEnv({
      PATH: "/usr/bin",
      HOME: "/home/node",
      DOCKER_HOST: "unix:///var/run/docker.sock",
      WORKER_DATABASE_URL: "postgresql://replay_worker:x@127.0.0.1/db",
      INTERNAL_API_SECRET: "wk:abc",
      R2_BACKUP_SECRET_ACCESS_KEY: "x",
      BACKUP_DATABASE_URL: "postgresql://replay_backup:x@127.0.0.1/db",
    });
    assert.deepEqual(env, { PATH: "/usr/bin", HOME: "/home/node", DOCKER_HOST: "unix:///var/run/docker.sock" });
  });
});
