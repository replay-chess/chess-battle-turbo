// The capacity runs' rehearsal guards (verify-1 plan-completeness F4).
import assert from "node:assert/strict";
import { test } from "node:test";
import { LaunchGuardError } from "./guard";
import { assertNotLive, assertRehearsalDb, assertRehearsalSocket } from "./rehearsal-target";

const NEON = "postgresql://u:p@ep-calm-1.us-east-1.aws.neon.tech/rehearsal";

test("the database: loopback always; a remote one only with --rehearsal, the allow-list and (Neon) the window flag", () => {
  assert.equal(assertRehearsalDb("postgresql://u:p@127.0.0.1:56900/replay", { env: {}, argv: [] }).kind, "loopback");
  assert.throws(() => assertRehearsalDb(NEON, { env: {}, argv: ["--rehearsal", "--i-am-in-the-window"] }), /LAUNCH_ALLOWED_HOSTS/);
  const env = { LAUNCH_ALLOWED_HOSTS: "ep-calm-1.us-east-1.aws.neon.tech" };
  assert.throws(() => assertRehearsalDb(NEON, { env, argv: ["--rehearsal"] }), /i-am-in-the-window/);
  assert.throws(() => assertRehearsalDb(NEON, { env, argv: ["--i-am-in-the-window"] }), /--rehearsal/);
  assert.equal(assertRehearsalDb(NEON, { env, argv: ["--rehearsal", "--i-am-in-the-window"] }).kind, "neon-window");
});

test("never a database that has opened (the launch.opened audit row)", async () => {
  const db = (n: number) => ({ $queryRawUnsafe: async <T>() => [{ n }] as T });
  await assertNotLive(db(0));
  await assert.rejects(assertNotLive(db(1)), (e: unknown) => e instanceof LaunchGuardError && /live production/.test(e.message));
});

test("the socket: loopback or exactly the rehearsal lane over TLS; never the live socket", () => {
  assert.equal(assertRehearsalSocket("ws://localhost:5902"), "localhost");
  assert.equal(assertRehearsalSocket("wss://ws-next.playchess.tech"), "ws-next.playchess.tech");
  assert.throws(() => assertRehearsalSocket("wss://ws-chess.playchess.tech"), /not the rehearsal lane/);
  assert.throws(() => assertRehearsalSocket("ws://ws-next.playchess.tech"), /TLS only/);
  assert.throws(() => assertRehearsalSocket("wss://ws-next.playchess.tech.evil.test"), /not the rehearsal lane/);
  assert.throws(() => assertRehearsalSocket("nope"), /does not parse/);
});
