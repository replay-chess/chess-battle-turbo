import { randomUUID } from "node:crypto";
import { parseArgs, type ParseArgsConfig } from "node:util";
import { print, log, LOCAL, RigError, scrub, WEB } from "./env";
import { closeAllSessions, Session, signInTicket } from "./clerk";
import { releaseLocks, warnAboutPlaywright } from "./locks";
import { letterOf, OPPONENTS } from "./users";

const USAGE = `rig: test the native apps against the dev backend (README.md has examples)

  rig users [--offline]                          the E2E users, their state now, who uses which tonight
  rig token <letter>                             a fresh Clerk session token (60 s), alone on stdout
  rig ticket <letter>                            a single-use sign-in ticket (10 min) for a debug build
  rig api <letter|-> <METHOD> <path> [json|-]    call the API with the Bearer token only
      [-H 'name: value'] [--idem] [--raw]
  rig opponent <letter> --mode queue|friend|accept|arena [--time 3+0]
      [--style normal|slow|resign|offer-draw|disconnect|abort|rematch|mate-fast]
      [--color white|black|random] [--rated] [--position <slug>] [--code <code or link>]
      [--slug <tournament>] [--invite <code>] [--at <moves>] [--away <s>] [--think <ms>]
      [--on-draw accept|decline|ignore] [--on-rematch accept|decline|ignore] [--games <n>]
      [--wait <s>] [--linger <s>] [--max-min <n>] [--trace]
  rig live-check <letter> <letter>               one full game between two scripted players: PASS or FAIL
  rig smoke [letter]                             every new endpoint and the most used old ones, against their contracts
  rig reset <letter> [--persona <name>] [--force]
  rig seed <letter> --home|--train|--review [--archive]|--tournament
  rig shots compare <shot> <reference> [--out x.png]
  rig shots zoom <shot> <x> <y> <w> <h> [--scale 6] [--out x.png]
  rig shots sheet <folder> [--out x.png] [--columns 5]

--local anywhere in a command uses the local backend (scripts/native/dev-server.sh) instead of the deployed dev site.

Exit codes: 0 fine, 1 failed, 2 wrong usage, 3 nobody turned up, 4 time limit, 75 the user is busy (try again).`;

type Options = NonNullable<ParseArgsConfig["options"]>;
function parse<const O extends Options>(args: string[], options: O) {
  try {
    return parseArgs({ args, options, allowPositionals: true, strict: true });
  } catch (err) {
    throw new RigError((err as Error).message, 2);
  }
}

function oneOf<T extends string>(name: string, value: string, allowed: readonly T[]): T {
  if (!allowed.includes(value as T)) throw new RigError(`--${name} is one of ${allowed.join(", ")}; got "${value}"`, 2);
  return value as T;
}

function num(name: string, value: string, min: number, max: number): number {
  const n = Number(value);
  if (value.trim() === "" || !Number.isFinite(n) || n < min || n > max) throw new RigError(`--${name} is a number from ${min} to ${max}; got "${value}"`, 2);
  return n;
}

const cleanups: Array<() => Promise<unknown>> = [];
let leaving = false;
async function leave(code: number): Promise<never> {
  if (!leaving) {
    leaving = true;
    const force = setTimeout(() => process.exit(code || 1), 20_000);
    for (const c of cleanups) await c().catch(() => undefined);
    await closeAllSessions().catch(() => undefined);
    clearTimeout(force);
    releaseLocks();
  }
  process.exit(code);
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => {
    if (leaving) process.exit(130);
    log("stopping: leaving games and closing sessions");
    void leave(130);
  });
}

function timeLimit(minutes: number): void {
  setTimeout(() => {
    log(`time limit of ${minutes} min reached: leaving games and closing sessions`);
    void leave(4);
  }, minutes * 60_000).unref();
}

async function readStdin(): Promise<string> {
  let s = "";
  for await (const chunk of process.stdin) s += chunk;
  return s;
}

const commands: Record<string, (args: string[]) => Promise<number | void>> = {
  async users(args) {
    const { values } = parse(args, { offline: { type: "boolean", default: false } });
    await (await import("./userstable")).usersTable(values.offline);
  },

  async token(args) {
    const { positionals } = parse(args, {});
    const s = await Session.open(letterOf(positionals[0]));
    process.stdout.write(`${await s.token()}\n`);
  },

  async ticket(args) {
    const { positionals } = parse(args, {});
    process.stdout.write(`${await signInTicket(letterOf(positionals[0]), 600)}\n`);
  },

  async api(args) {
    const { positionals, values } = parse(args, {
      header: { type: "string", short: "H", multiple: true, default: [] },
      idem: { type: "boolean", default: false },
      raw: { type: "boolean", default: false },
    });
    const [who, method, path, given] = positionals;
    if (!who || !method || !path?.startsWith("/")) throw new RigError("usage: rig api <letter|-> <METHOD> </path> [json|-]", 2);
    const session = who === "-" ? null : await Session.open(letterOf(who));
    const body = given === "-" ? await readStdin() : given;
    const headers: Record<string, string> = { Accept: path.startsWith("/api/coach/messages") && method.toUpperCase() === "POST" ? "text/event-stream" : "application/json" };
    if (session) headers.Authorization = `Bearer ${await session.token()}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (values.idem) headers["Idempotency-Key"] = randomUUID();
    for (const h of values.header) {
      const i = h.indexOf(":");
      if (i < 1) throw new RigError(`-H expects "name: value", got "${h}"`, 2);
      headers[h.slice(0, i).trim()] = h.slice(i + 1).trim();
    }
    const t0 = Date.now();
    const res = await fetch(WEB + path, { method: method.toUpperCase(), headers, body, redirect: "manual", signal: AbortSignal.timeout(90_000) });
    const type = res.headers.get("content-type") ?? "";
    log(`HTTP ${res.status} ${type.split(";")[0]} after ${Date.now() - t0} ms${res.headers.get("location") ? ` → ${res.headers.get("location")}` : ""}`);
    if (type.startsWith("text/event-stream") && res.body) {
      const text = new TextDecoder();
      for await (const chunk of res.body) process.stdout.write(scrub(text.decode(chunk, { stream: true })));
      log(`stream ended after ${Date.now() - t0} ms`);
    } else {
      const text = await res.text();
      if (type.startsWith("text/html") && path.startsWith("/api/") && !values.raw) log(`an HTML page: this path is not an API route on ${LOCAL ? "the local build" : "the deployed dev build; try rig --local"}`);
      else if (!values.raw && type.startsWith("application/json")) print(JSON.stringify(JSON.parse(text), null, 2));
      else if (text) print(text);
    }
    return res.status < 400 ? 0 : 1;
  },

  async smoke(args) {
    const { positionals } = parse(args, {});
    const letter = letterOf(positionals[0] ?? "O");
    if (!OPPONENTS.includes(letter)) throw new RigError(`smoke clears the user's bio: take a spare letter (${OPPONENTS.join(", ")})`, 2);
    timeLimit(10);
    return (await import("./smoke")).smoke(letter, "P");
  },

  async opponent(args) {
    const o = await import("./opponent");
    const { DEFAULTS, STYLES } = await import("./player");
    const { positionals, values: v } = parse(args, {
      mode: { type: "string" },
      time: { type: "string", default: "3+0" },
      style: { type: "string", default: "normal" },
      color: { type: "string", default: "random" },
      rated: { type: "boolean", default: false },
      position: { type: "string" },
      code: { type: "string" },
      slug: { type: "string" },
      invite: { type: "string" },
      at: { type: "string", default: String(DEFAULTS.at) },
      away: { type: "string", default: String(DEFAULTS.away) },
      think: { type: "string" },
      "on-draw": { type: "string", default: "accept" },
      "on-rematch": { type: "string", default: "accept" },
      games: { type: "string", default: String(DEFAULTS.games) },
      wait: { type: "string", default: "600" },
      linger: { type: "string", default: "60" },
      "max-min": { type: "string", default: "25" },
      trace: { type: "boolean", default: false },
    });
    const replies = ["accept", "decline", "ignore"] as const;
    const parsed = {
      letter: letterOf(positionals[0]),
      mode: oneOf("mode", v.mode ?? "", o.MODES),
      tc: oneOf("time", v.time, o.TIMES),
      color: oneOf("color", v.color, ["white", "black", "random"] as const),
      rated: v.rated,
      position: v.position,
      code: v.code,
      slug: v.slug,
      inviteCode: v.invite,
      waitSec: num("wait", v.wait, 5, 3_600),
      lingerSec: num("linger", v.linger, 0, 60),
      player: {
        style: oneOf("style", v.style, STYLES),
        at: num("at", v.at, 0, 200),
        away: num("away", v.away, 0, 600),
        think: v.think === undefined ? null : num("think", v.think, 0, 120_000),
        onDraw: oneOf("on-draw", v["on-draw"], replies),
        onRematch: oneOf("on-rematch", v["on-rematch"], replies),
        games: num("games", v.games, 1, 20),
        trace: v.trace,
      },
    };
    warnAboutPlaywright();
    timeLimit(num("max-min", v["max-min"], 1, 90));
    cleanups.push(o.leaveCleanly);
    await o.runOpponent(parsed);
  },

  async "live-check"(args) {
    const { positionals, values } = parse(args, { think: { type: "string", default: "400" } });
    const l = await import("./livecheck");
    const [a, b] = [letterOf(positionals[0]), letterOf(positionals[1])];
    warnAboutPlaywright();
    timeLimit(5);
    cleanups.push(l.stopLiveCheck);
    return (await l.liveCheck(a, b, num("think", values.think, 0, 5_000))) ? 0 : 1;
  },

  async reset(args) {
    const { positionals, values } = parse(args, { persona: { type: "string" }, force: { type: "boolean", default: false } });
    const letter = letterOf(positionals[0]);
    warnAboutPlaywright();
    timeLimit(10);
    await (await import("./reset")).reset(letter, { persona: values.persona, force: values.force });
  },

  async seed(args) {
    const { positionals, values } = parse(args, {
      home: { type: "boolean", default: false },
      train: { type: "boolean", default: false },
      review: { type: "boolean", default: false },
      tournament: { type: "boolean", default: false },
      archive: { type: "boolean", default: false },
    });
    const letter = letterOf(positionals[0]);
    warnAboutPlaywright();
    timeLimit(15);
    await (await import("./seed")).seed(letter, values);
  },

  async shots(args) {
    const { positionals, values } = parse(args, { out: { type: "string" }, scale: { type: "string", default: "6" }, columns: { type: "string", default: "5" } });
    await (await import("./shots")).shots(positionals, { out: values.out, scale: num("scale", values.scale, 1, 32), columns: num("columns", values.columns, 1, 12) });
  },
};

const [name, ...rest] = process.argv.slice(2);
if (!name || name === "help" || name === "--help" || name === "-h") {
  print(USAGE);
  process.exit(name ? 0 : 2);
}
const run = commands[name];
if (!run) {
  log(`unknown command "${name}"\n\n${USAGE}`);
  process.exit(2);
}
run(rest).then(
  (code) => leave(code ?? 0),
  (err: Error) => {
    log(err instanceof RigError ? `rig: ${err.message}` : `rig: ${err.stack ?? err}`);
    return leave(err instanceof RigError ? err.exitCode : 1);
  },
);
