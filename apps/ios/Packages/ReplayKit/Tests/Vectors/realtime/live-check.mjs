// Runs LiveServerTests against the dev server with two E2E members (docs/native/analysis/03 §2).
//   node live-check.mjs [apps/web/.env.test]
// The tests must be built: `scripts/test.sh --mac RCRealtimeTests`, then RC_SCRATCH=<that build's spm folder>.
// It makes a session for each member in Clerk's development instance, gives the two session tokens to the test process in
// its environment, and ends the sessions afterwards. Nothing secret is printed or written to a file.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const envFile = process.argv[2] ?? path.resolve(here, "../../../../../../../apps/web/.env.test");
const env = Object.fromEntries(
  readFileSync(envFile, "utf8").split("\n").map((l) => l.match(/^([A-Z0-9_]+)=(.*)$/)).filter(Boolean)
    .map(([, k, v]) => [k, v.trim().replace(/^(["'])(.*)\1$/, "$2")]),
);
const secret = env.CLERK_SECRET_KEY ?? "";
if (!secret.startsWith("sk_test_")) throw new Error("CLERK_SECRET_KEY must be the development instance's");

async function clerk(method, route, body) {
  const r = await fetch(`https://api.clerk.com/v1${route}`, {
    method,
    headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
    body: body && JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`Clerk ${method} ${route.split("?")[0]}: ${r.status}`);
  return r.json();
}

const sessions = [];
async function sessionToken(letter) {
  const [user] = await clerk("GET", `/users?email_address=${encodeURIComponent(env[`E2E_USER_${letter}_EMAIL`])}`);
  if (!user) throw new Error(`No user ${letter}`);
  const session = await clerk("POST", "/sessions", { user_id: user.id });
  sessions.push(session.id);
  return (await clerk("POST", `/sessions/${session.id}/tokens`, {})).jwt;
}

let status = 1;
try {
  const run = spawnSync("swift", ["test", "--skip-build", ...(process.env.RC_SCRATCH ? ["--scratch-path", process.env.RC_SCRATCH] : []), "--filter", "LiveServerTests"], {
    cwd: process.env.RC_PACKAGE ?? path.resolve(here, "../../.."),
    stdio: "inherit",
    env: {
      ...process.env,
      RC_LIVE_API: process.env.RC_LIVE_API ?? "https://replay-chess-dev-replaychess007-1069.vercel.app",
      RC_LIVE_SOCKET: process.env.RC_LIVE_SOCKET ?? "wss://ws-dev.80-225-200-210.sslip.io",
      RC_LIVE_SESSION_A: await sessionToken("O"),
      RC_LIVE_SESSION_B: await sessionToken("P"),
    },
  });
  status = run.status ?? 1;
} finally {
  for (const id of sessions) await clerk("POST", `/sessions/${id}/revoke`).catch(() => {});
}
process.exit(status);
