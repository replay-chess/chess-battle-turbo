// Runs LocalServerTests: the Swift client against the real socket server (apps/web-socket) in this process, without a
// database (docs/native/analysis/03 §21.4). The tests must be built: `scripts/test.sh --mac RCRealtimeTests`, then
// RC_SCRATCH=<that build's spm folder>. From the repository's root:
//   apps/web-socket/node_modules/.bin/tsx apps/ios/Packages/ReplayKit/Tests/Vectors/realtime/local-check.mts
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseSocketKeyRing } from "../../../../../../../packages/contracts/src/socket/token";
import { signPresenceTicket } from "../../../../../../../packages/domain/src/presence/ticket";
import { createSocketServer, type SocketServerHandle } from "../../../../../../web-socket/src/app";
import { SILENT_LOGGER, createMemoryMetrics } from "../../../../../../web-socket/src/ports";
import {
  MemoryPersistence,
  MemoryTelemetry,
  SOCKET_TOKEN_SECRET,
  record,
  testEnv,
  testTiming,
  token,
  user,
} from "../../../../../../web-socket/test/helpers";

const persistence = new MemoryPersistence();
const make = () =>
  createSocketServer({
    env: testEnv(),
    persistence,
    telemetry: new MemoryTelemetry(),
    metrics: createMemoryMetrics(),
    log: SILENT_LOGGER,
    timing: testTiming({ firstMoveMs: 30_000, graceMs: 20_000, rematchMs: 20_000 }),
    drainTimeoutMs: 1_000,
  });

let server: SocketServerHandle = make();
const port = await server.listen(0, "127.0.0.1");
const w = user("vera_b");
const b = user("knightowl_88");
const game = () => persistence.add(record({ white: w, black: b })).ref;

// What a client cannot do from its side: break a player's links, or restart the server.
const control = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  if (url.pathname === "/drop") {
    for (const s of server.io.sockets.sockets.values()) if (s.data.userRef === url.searchParams.get("user")) s.conn.close();
  } else if (url.pathname === "/restart") {
    await server.shutdown();
    server = make();
    await server.listen(port, "127.0.0.1");
  }
  res.end("ok");
});
await new Promise<void>((done) => control.listen(0, "127.0.0.1", done));
const address = control.address();

const here = path.dirname(fileURLToPath(import.meta.url));
const run = spawn("swift", ["test", "--skip-build", ...(process.env.RC_SCRATCH ? ["--scratch-path", process.env.RC_SCRATCH] : []), "--filter", "LocalServerTests"], {
  cwd: process.env.RC_PACKAGE ?? path.resolve(here, "../../.."),
  stdio: "inherit",
  env: {
    ...process.env,
    RC_LOCAL_SERVER: JSON.stringify({
      socket: `ws://127.0.0.1:${port}`,
      control: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`,
      white: { ref: w.ref, token: token(w) },
      black: { ref: b.ref, token: token(b) },
      games: [game(), game(), game()],
      ticket: signPresenceTicket({ watcher: w.ref, target: b.ref, now: new Date() }, parseSocketKeyRing(SOCKET_TOKEN_SECRET)),
    }),
  },
});
run.on("exit", async (code) => {
  control.close();
  await server.shutdown();
  process.exit(code ?? 1);
});
