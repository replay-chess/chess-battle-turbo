// The files, the indexes and the numbers: can an app read this with the rules of the README, and does it add up?
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { chain, find, get, indexOf, LIST, NAMES, none, readJson, ROOT, ROUTE_FILES, walk, walkFiles, type Answer, type Json, type Obj } from "./support/read";

const NOW = Date.parse("2026-12-24T18:30:00Z");
const PACKAGE = fileURLToPath(new URL("../", import.meta.url));

test("the scenarios asked for exist, and chains are short and end", () => {
  const wanted = ["member-default", "new-user", "non-member", "lapsed", "payment-problem", "store-member-ios", "store-member-android", "heavy-user", "empty", "errors", "maintenance", "update-required", "signed-out", "screenshots"];
  assert.deepEqual(wanted.filter((n) => !NAMES.includes(n)), []);
  for (const name of NAMES) {
    const c = chain(name);
    assert.ok(c.length <= 4, `${name} has ${c.length} levels`);
    assert.equal(c.at(-1)?.scenario, "member-default");
    const index = indexOf(name);
    assert.equal(index.scenario, name);
    assert.equal(Date.parse(index.now), NOW);
    assert.equal(index.timeZone, "Europe/London");
    assert.equal(index.session.signedIn, index.session.userRef !== null);
    assert.equal(LIST.scenarios.find((s) => s.name === name)?.extends, index.extends);
  }
  for (const [alias, name] of Object.entries(LIST.aliases)) assert.ok(NAMES.includes(name) && !NAMES.includes(alias), alias);
});

test("every file is listed and every listed file exists, also on a disk that ignores case", () => {
  const problems: string[] = [];
  for (const name of NAMES) {
    const index = indexOf(name);
    const files = walkFiles(ROOT, `${name}/`).map((f) => f.slice(name.length + 1)).filter((f) => f !== "index.json");
    const listed = new Set([...index.routes.flatMap((r) => [r.file, ...(r.then ?? [])]), ...index.sockets.map((s) => s.file)]);
    for (const f of files) if (!listed.has(f)) problems.push(`${name}/${f} is in no index`);
    for (const f of listed) if (!files.includes(f)) problems.push(`${name}/${f} does not exist`);
    if (new Set(files.map((f) => f.toLowerCase())).size !== files.length) problems.push(`${name}: names differ only in case`);
    for (const f of files) if (f.length > 180 || !/^[\w./{}=,-]+$/.test(f)) problems.push(`${name}/${f}: a name that some tools cannot handle`);
  }
  none(problems, "problems with files");
});

/** Endpoints whose parameter the server requires. Those with free text take any text. */
const NEEDS: Record<string, string> = { "/api/positions": "collection", "/api/openings/index": "family", "/api/tournaments": "tab", "/api/practice/context": "game", "/api/search": "q", "/api/me/search": "q" };
const FREE = ["game", "q"];
test("each route of an index is reachable by the rules of README section 3", () => {
  const problems: string[] = [];
  for (const name of NAMES) {
    for (const route of indexOf(name).routes) {
      const path = route.path.replace(/\{\w+\}/g, "zzz");
      const query = Object.fromEntries(Object.entries(route.query ?? {}).map(([k, v]) => [k, v === "*" ? "zzz" : v]));
      const found = find(name, { method: route.method, path, query, ...(route.body ? { body: route.body } : {}) });
      if (found?.route !== route) problems.push(`${name}: ${route.method} ${route.path} ${JSON.stringify(route.query ?? route.body ?? {})} is hidden by ${found?.file}`);
      const need = NEEDS[route.path];
      const plain = need && FREE.includes(need) ? { [need]: "something else" } : {};
      if ((route.query || route.body) && !(need && !FREE.includes(need)) && !find(name, { method: route.method, path, query: plain })) problems.push(`${name}: ${route.method} ${route.path} answers only with ${JSON.stringify(route.query ?? route.body)}`);
    }
  }
  none(problems, "routes nobody reaches");
});

test("nobody can read an answer that a scenario forbids", () => {
  const status = (scenario: string, path: string) => {
    const f = find(scenario, { method: "GET", path });
    return f ? readJson<Answer>(f.file).status : 404;
  };
  const game = indexOf("member-default").routes.find((r) => /^\/api\/review\/c\w{24}$/.test(r.path))?.path ?? "";
  for (const s of ["non-member", "lapsed", "paused", "trial-ended", "payment-failed"]) for (const path of [game, "/api/train/today", "/api/me/games"]) assert.equal(status(s, path), 402, `${s} ${path}`);
  for (const path of ["/api/me", "/api/home", game]) assert.equal(status("signed-out", path), 401, path);
  assert.equal(status("signed-out", "/api/openings/italian-game"), 200);
  for (const s of ["member-default", "trial", "payment-problem", "store-member-ios", "store-member-android", "screenshots"]) assert.equal(status(s, game), 200, s);
  assert.equal(status("maintenance", "/api/me"), 503);
  assert.equal(status("update-required", "/api/me"), 426);
});

const STRINGS: { file: string; path: string; value: string }[] = [];
for (const file of NAMES.flatMap((n) => walkFiles(ROOT, `${n}/`))) walk(readJson<Json>(file), (v, path) => typeof v === "string" && STRINGS.push({ file, path, value: v }));

test("no address, e-mail or secret of the real world", () => {
  const problems: string[] = [];
  for (const { file, path, value } of STRINGS) {
    const say = (what: string) => problems.push(`${file}${path}: ${what}: ${value.slice(0, 90)}`);
    for (const m of value.matchAll(/[\w.+-]+@([\w-]+\.)+[a-z]{2,}/gi)) if (!m[0].endsWith("@example.com")) say("e-mail");
    for (const m of value.matchAll(/\b(?:https?|wss?):\/\/([^/\s"'<>)?#]+)/gi)) if (!/(^|\.)example\.com$/.test(m[1] ?? "")) say("address");
    if (/\bplaychess\.tech\b|sslip\.io|vercel\.app/.test(value)) say("our own server");
    if (/\beyJ[\w-]{10,}\.|\b(sk|pk|rk)_(live|test)_|\bsk-[\w-]{16,}|-----BEGIN|\bwhsec_|\bAKIA[0-9A-Z]{12,}/.test(value)) say("looks like a secret");
  }
  none(problems, "strings that must not be here");
});

test("bundled pictures are named in the README", () => {
  const readme = readFileSync(`${PACKAGE}README.md`, "utf8");
  const names = new Set(STRINGS.flatMap(({ value }) => (value.startsWith("fixture://images/") ? [value.slice("fixture://images/".length).replace(/^legend-.+$/, "legend-<slug>")] : [])));
  assert.ok(names.size > 3);
  none([...names].filter((n) => !readme.includes(`\`${n}\``)), "pictures the README does not list");
});

test("every bundled picture has a file", () => {
  const names = new Set(STRINGS.flatMap(({ value }) => (value.startsWith("fixture://images/") ? [value.slice("fixture://images/".length)] : [])));
  none([...names].filter((n) => !existsSync(`${PACKAGE}images/${n}.jpg`)), "pictures without a file");
});

/** The London calendar day (winter time is UTC). */
const day = (ms: number) => Math.floor(ms / 86_400_000);
test("dates are right for 24 December 2026, 18:30, and the labels agree with them", () => {
  const problems: string[] = [];
  let labels = 0;
  for (const { file, answer } of ROUTE_FILES) {
    if (!answer.body || typeof answer.body !== "object") continue;
    walk(answer.body, (v, path) => {
      if (typeof v !== "object" || v === null || Array.isArray(v)) return;
      const say = (text: string) => problems.push(`${file}${path}: ${text}`);
      for (const key of ["playedAt", "createdAt", "computedAt", "joinedAt", "achievedAt", "completedAt", "endedAt"]) {
        const at = v[key];
        if (typeof at === "string" && Date.parse(at) > NOW) say(`${key} ${at} is in the future`);
      }
      const at = typeof v.playedAt === "string" ? Date.parse(v.playedAt) : null;
      const label = [v.playedAtLabel, v.dateLabel].find((x) => typeof x === "string") as string | undefined;
      if (at !== null && label !== undefined) {
        labels++;
        const ago = day(NOW) - day(at);
        const word = label.toLowerCase();
        const date = new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
        // The archive always prints the date; Home, the bank and the coach say "today" and "yesterday".
        const right = label.includes(date) || (ago === 0 && word.startsWith("today")) || (ago === 1 && word.startsWith("yesterday"));
        if (!right) say(`played ${String(v.playedAt)}, label "${label}"`);
      }
      if (typeof v.startsAt === "string" && typeof v.endsAt === "string" && typeof v.phase === "string") {
        const [from, to] = [Date.parse(v.startsAt), Date.parse(v.endsAt)];
        const ok = { live: from <= NOW && NOW < to, upcoming: from > NOW, lobby: from > NOW, finished: to <= NOW }[v.phase];
        if (ok === false) say(`${v.phase} from ${v.startsAt} to ${v.endsAt}`);
      }
      if (v.isDue === false && v.nextLabel === null) say("a card that is not due has no date");
    });
  }
  none(problems, "dates that do not fit");
  assert.ok(labels > 300, `only ${labels} labels`);
});

test("the same number is the same on every screen", () => {
  for (const name of ["member-default", "screenshots", "empty", "trial"]) {
    const bank = get(name, "/api/train/bank") as { counts: { due: number; all: number }; rows: Obj[] };
    const today = get(name, "/api/train/today") as { due: { shown: number }; allTraining: { bank: { due: number; total: number } }; plan: { done: number; total: number; steps: Obj[] } };
    const badges = get(name, "/api/me/badges");
    const me = get(name, "/api/me") as { badges: Obj; user: { ratingLabel: string | null } };
    const { due, all } = bank.counts;
    assert.deepEqual([badges.bankDue, me.badges.bankDue, today.due.shown, today.allTraining.bank.due], [due, due, due, due], `${name}: due`);
    assert.equal(today.allTraining.bank.total, all, `${name}: cards`);
    assert.equal(bank.rows.length, all, `${name}: rows`);
    assert.equal(today.plan.steps.filter((s) => s.status === "done").length, today.plan.done, `${name}: plan`);
    const home = get(name, "/api/home") as { bank: { due: number; total: number } | null; recent: { gameRef: string }[]; stats: { ratingLabel: { headline: string } | null } };
    if (home.bank) assert.deepEqual([home.bank.due, home.bank.total], [due, all], `${name}: home`);
    if (home.stats?.ratingLabel && me.user.ratingLabel) assert.equal(home.stats.ratingLabel.headline, me.user.ratingLabel, `${name}: rating`);
    const first = find(name, { method: "GET", path: "/api/me/games" });
    const games = readJson<{ body: { data: { ref: string }[]; meta: { counts: { all: number } } } }>(first?.file ?? "").body;
    assert.deepEqual(home.recent.map((g) => g.gameRef), games.data.slice(0, home.recent.length).map((g) => g.ref), `${name}: recent games`);
  }
});

test("a list with pages is complete: the counts are the rows, and every game opens", () => {
  for (const name of ["member-default", "screenshots"]) {
    const refs: string[] = [];
    let cursor: string | null = null;
    let total = 0;
    do {
      const found = find(name, { method: "GET", path: "/api/me/games", ...(cursor ? { query: { cursor } } : {}) });
      const body = readJson<{ body: { data: { ref: string; mode: string }[]; meta: { nextCursor: string | null; counts?: { all: number } } } }>(found?.file ?? "").body;
      total ||= body.meta.counts?.all ?? 0;
      refs.push(...body.data.map((g) => g.ref));
      cursor = body.meta.nextCursor;
    } while (cursor);
    assert.equal(refs.length, total, name);
    assert.equal(new Set(refs).size, total, name);
    for (const ref of refs) assert.equal((get(name, `/api/games/${ref}`).snapshot as { ref: string }).ref, ref);
  }
});

test("screenshots holds what the store pictures need", () => {
  const s = "screenshots";
  const bank = get(s, "/api/train/bank") as { counts: { due: number; all: number }; rows: { opponent: string }[] };
  assert.deepEqual([bank.counts.due, bank.counts.all], [4, 12]);
  const w = get(s, "/api/train/weakness") as { top: { you: number; inBank: number }[]; more: { you: number }[] };
  const rates = [...w.top, ...w.more].map((r) => r.you);
  assert.equal(rates.length, 5);
  assert.ok((rates[0] ?? 0) > 1.5 * (rates[1] ?? 0), "the first pattern is not clearly the largest");
  const plan = (get(s, "/api/train/today") as { plan: { done: number; total: number } }).plan;
  assert.deepEqual([plan.done, plan.total], [1, 3]);
  const shown = ["/api/home", "/api/me/games", "/api/train/bank", "/api/train/today", "/api/train/weakness", "/api/play/hub"].map((p) => JSON.stringify(readJson<Answer>(find(s, { method: "GET", path: p })?.file ?? "").body));
  for (const text of shown) assert.doesNotMatch(text, /Kasparov|Topalov|Shirov|"source":"(chesscom|lichess)"/i);
});

test("scenarios/ is what the sources give", () => {
  const out = execFileSync(process.execPath, ["--import", "tsx", "scripts/build.ts", "--check"], { cwd: PACKAGE, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  assert.match(out, /up to date/);
});
