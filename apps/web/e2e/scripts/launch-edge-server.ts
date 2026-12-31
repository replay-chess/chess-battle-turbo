// The launch-edge e2e web server (phase-13 plan §11.3, §12.2; QA package; playwright.config.ts `--project=launch-edge*`).
// Starts `next start` of a NEXT_PUBLIC_LAUNCH_EDGE=on build with PRELAUNCH_ALLOWLIST set to the Clerk user id of the
// allow-listed e2e member (e2e/personas/p13.ts), the way the owner lists ids on the `launch` Preview env.
//
// The id comes from that member's row in the run's database (`users.googleId`, a loopback database only: e2e/fixtures/
// db.ts); a row that still holds the harness placeholder (never signed in) falls back to a READ of the Clerk development
// instance by email (no user is created or changed). Prints the number of ids, never an id.
//
//   npx tsx e2e/scripts/launch-edge-server.ts --port <port>
import { spawn } from "node:child_process";
import { withE2eDb } from "../fixtures/db";
import { prelaunchAllowListEmails } from "../personas/p13";

const CLERK_ID = /^user_[A-Za-z0-9]+$/;

function portArg(argv: readonly string[]): string {
  const i = argv.indexOf("--port");
  const port = i >= 0 ? argv[i + 1] : undefined;
  if (!port || !/^\d+$/.test(port)) throw new Error("usage: launch-edge-server.ts --port <port>");
  return port;
}

async function idsFromDatabase(emails: readonly string[]): Promise<Map<string, string>> {
  const rows = await withE2eDb((db) =>
    db.user.findMany({ where: { email: { in: [...emails] } }, select: { email: true, googleId: true } }),
  );
  return new Map(rows.filter((r) => CLERK_ID.test(r.googleId)).map((r) => [r.email, r.googleId]));
}

async function idFromClerk(email: string): Promise<string | null> {
  if (!process.env.CLERK_SECRET_KEY) return null;
  const { createClerkClient } = await import("@clerk/nextjs/server");
  const clerk = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY });
  const { data } = await clerk.users.getUserList({ emailAddress: [email], limit: 1 });
  return data[0]?.id ?? null;
}

export async function resolveAllowList(emails: readonly string[]): Promise<{ ids: string[]; fromClerk: number }> {
  const fromDb = await idsFromDatabase(emails);
  const ids: string[] = [];
  let fromClerk = 0;
  for (const email of emails) {
    const id = fromDb.get(email) ?? (await idFromClerk(email));
    if (!id) throw new Error(`launch-edge-server: no Clerk user id for one allow-listed e2e member (letter row missing)`);
    if (!fromDb.has(email)) fromClerk += 1;
    ids.push(id);
  }
  return { ids, fromClerk };
}

async function main(): Promise<void> {
  const port = portArg(process.argv.slice(2));
  const { ids, fromClerk } = await resolveAllowList(prelaunchAllowListEmails());
  console.log(`launch-edge-server: PRELAUNCH_ALLOWLIST has ${ids.length} id(s) (${ids.length - fromClerk} from the database)`);
  const child = spawn("pnpm", ["start", "--port", port], {
    stdio: "inherit",
    env: { ...process.env, PRELAUNCH_ALLOWLIST: ids.join(",") },
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => child.kill(signal));
  child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
}

if (process.argv[1]?.endsWith("launch-edge-server.ts")) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
