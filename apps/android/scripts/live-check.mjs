#!/usr/bin/env node
// scripts/live-check.mjs [letter] [gradle options]    :core:data on this computer against the dev site (DevServerTest)
// scripts/live-check.mjs [letter] --phone             Clerk and the client on the phone ANDROID_SERIAL (ClerkAuthProviderTest)
// scripts/live-check.mjs [letter] --app [web path]    starts the installed debug app on ANDROID_SERIAL, signed in
//
// The person is E2E member A to P (default P).
//
// Reads CLERK_SECRET_KEY (the development instance), NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY and E2E_USER_<letter>_EMAIL from
// RC_E2E_ENV_FILE, by default apps/web/.env.test of this checkout (docs/native/analysis/02 section 12). The secret and the
// address of the person stay in this process. The computer gets session tokens over an address that nobody can guess, the
// phone gets a ticket that works once.
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const project = fileURLToPath(new URL("..", import.meta.url));
const options = process.argv.slice(2);
const letter = (/^[A-Pa-p]$/.test(options[0] ?? "") ? options.shift() : "P").toUpperCase();
const place = ["--phone", "--app"].includes(options[0]) ? options.shift() : null;

const env = parseEnv(readFileSync(process.env.RC_E2E_ENV_FILE ?? `${project}/../web/.env.test`, "utf8"));
const secret = env.CLERK_SECRET_KEY ?? "";
const email = env[`E2E_USER_${letter}_EMAIL`];
if (!secret.startsWith("sk_test_")) throw new Error("CLERK_SECRET_KEY is not the one of the development instance");
if (!email) throw new Error(`E2E_USER_${letter}_EMAIL is missing`);

async function clerk(path, body) {
  const answer = await fetch(`https://api.clerk.com/v1${path}`, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
    body: body && JSON.stringify(body),
  });
  if (!answer.ok) throw new Error(`Clerk answered ${answer.status} to ${path.split("?")[0].replace(/sess_\w+/, "{session}")}`);
  return answer.json();
}

const gradle = (tasks, extra = {}) =>
  new Promise((done) =>
    spawn("bash", ["-c", '. scripts/env.sh; gradle_run "$@"', "live-check", ...tasks, ...options], {
      cwd: project,
      stdio: "inherit",
      env: { ...process.env, ...extra },
    }).on("exit", (status) => done(status ?? 1)),
  );

const [user] = await clerk(`/users?email_address=${encodeURIComponent(email)}`);
if (!user) throw new Error(`Clerk does not know member ${letter}`);
process.exit(await (place === "--phone" ? checkPhone() : place === "--app" ? startApp() : checkComputer()));

function adb(...args) {
  const serial = process.env.ANDROID_SERIAL;
  if (!serial) throw new Error("Set ANDROID_SERIAL");
  const sdk = process.env.ANDROID_HOME ?? `${process.env.HOME}/Library/Android/sdk`;
  return spawnSync(`${sdk}/platform-tools/adb`, ["-s", serial, ...args], { encoding: "utf8" }).stdout;
}

async function newTicket() {
  return (await clerk("/sign_in_tokens", { user_id: user.id, expires_in_seconds: 300 })).token;
}

async function startApp() {
  const route = options[0] ? ["--es", "rc_route", `'${options[0]}'`] : [];
  const activity = "tech.playchess.app/tech.playchess.replaychess.MainActivity";
  const text = adb("shell", "am", "start", "-W", "-S", "-n", activity, "--es", "rc_ticket", await newTicket(), ...route);
  // The first line repeats the ticket.
  console.log(text.split("\n").filter((line) => /^(Status|TotalTime|Error)/.test(line)).join("\n"));
  return text.includes("Status: ok") ? 0 : 1;
}

async function checkPhone() {
  const built = await gradle([":core:data:assembleDebugAndroidTest"]);
  if (built) return built;
  const id = "tech.playchess.replaychess.core.data.test";
  adb("install", "-r", "-t", `${project}/core/data/build/outputs/apk/androidTest/debug/data-debug-androidTest.apk`);

  const run = (test, ...extra) => {
    const values = ["rcClerkKey", env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY, ...extra];
    const given = values.flatMap((value, i) => (i % 2 ? [value] : ["-e", value]));
    const name = `tech.playchess.replaychess.core.data.auth.ClerkAuthProviderTest#${test}`;
    const text = adb("shell", "am", "instrument", "-w", "-e", "class", name, ...given, `${id}/androidx.test.runner.AndroidJUnitRunner`);
    console.log(`${test}: ${text.trim()}`);
    return text.includes("OK (1 test)");
  };
  // Every run is a new process, so the second one shows what is left after a restart.
  const passed = run("signIn", "rcTicket", await newTicket()) && run("theSessionIsStillThere", "rcRestore", "true");
  adb("uninstall", id);
  return passed ? 0 : 1;
}

async function checkComputer() {
  const session = await clerk("/sessions", { user_id: user.id });
  const path = `/${randomUUID()}`;
  const tokens = createServer((request, response) => {
    if (request.url !== path) return response.writeHead(404).end();
    clerk(`/sessions/${session.id}/tokens`, {}).then(
      ({ jwt }) => response.end(jwt),
      () => response.writeHead(502).end(),
    );
  });
  await new Promise((ready) => tokens.listen(0, "127.0.0.1", ready));
  try {
    return await gradle([":core:data:testDebugUnitTest", "--rerun", "--tests", "*DevServerTest"], {
      RC_LIVE_TOKENS: `http://127.0.0.1:${tokens.address().port}${path}`,
    });
  } finally {
    await clerk(`/sessions/${session.id}/revoke`, {});
    tokens.close();
  }
}
