// Phase 13 launch check of the dev seeds (phase-13 plan §3.1 "verify the guard", §12.1; interface check N13; P13-D1).
// The seeds have no SEED_TARGET switch: the target guard is the host allow-list (seed-guards.ts DEV_HOST_ALLOWLIST and
// seed/target.ts assertWriteTarget: the Neon dev endpoint or a local Postgres). Here: the production hosts are refused
// by every guard entry point, nothing can widen the allow-list from the environment, no seed talks to Clerk (so no
// sk_live_ key can be used by one), and every `pnpm seed*` entry resolves its database through the guard before it
// builds a client.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { DEV_ENV_FILE, SeedGuardError, assertDevTarget, assertFixtureContentTarget } from "./seed-guards";
import { assertWriteTarget, resolveWriteTarget } from "../seed/target";

const DB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PRODUCTION_HOSTS = [
  // new production branch (withered-cake-82837167, branch production): direct and pooled endpoint names
  "ep-shiny-shape-b8lvr0f5.c-14.us-east-1.aws.neon.tech",
  "ep-shiny-shape-b8lvr0f5-pooler.c-14.us-east-1.aws.neon.tech",
  // the old project (shy-morning-50748774), still serving the live site
  "ep-noisy-cake-a55zbrl9.us-east-2.aws.neon.tech",
  "ep-noisy-cake-a55zbrl9-pooler.us-east-2.aws.neon.tech",
  // any other host
  "db.playchess.tech",
  "10.42.0.30",
];
const url = (host: string) => `postgresql://neondb_owner:pw@${host}/neondb?sslmode=require`;

const tmp = mkdtempSync(path.join(tmpdir(), "p13-seed-guard-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

describe("every seed guard refuses the production hosts", () => {
  for (const host of PRODUCTION_HOSTS) {
    it(host, () => {
      assert.throws(() => assertWriteTarget(url(host)), SeedGuardError);
      assert.throws(() => assertDevTarget(url(host)), SeedGuardError);
      assert.throws(() => assertFixtureContentTarget(url(host)), SeedGuardError);
      assert.throws(() => resolveWriteTarget({ DIRECT_URL: url(host) }, tmp), SeedGuardError);
      assert.throws(() => resolveWriteTarget({ DATABASE_URL: url(host) }, tmp), SeedGuardError);
    });
  }

  it("a production URL in the dev env file is refused too (no shell value)", () => {
    const dir = mkdtempSync(path.join(tmp, "web-"));
    writeFileSync(path.join(dir, DEV_ENV_FILE), `DIRECT_URL="${url(PRODUCTION_HOSTS[0]!)}"\n`);
    assert.throws(() => resolveWriteTarget({}, dir), /refusing to write/);
  });

  it("the shell's DIRECT_URL wins over DATABASE_URL, and both are checked through it", () => {
    assert.throws(() => resolveWriteTarget({ DIRECT_URL: url(PRODUCTION_HOSTS[0]!), DATABASE_URL: url("127.0.0.1:5432") }, tmp), SeedGuardError);
    assert.equal(resolveWriteTarget({ DIRECT_URL: url("127.0.0.1:56900"), DATABASE_URL: url(PRODUCTION_HOSTS[0]!) }, tmp).host, "127.0.0.1");
  });

  it("refusals name the host only, never the credentials", () => {
    assert.throws(
      () => assertWriteTarget("postgresql://neondb_owner:Zq9pw@db.playchess.tech/neondb"),
      (e: unknown) => e instanceof SeedGuardError && !e.message.includes("Zq9pw") && e.message.includes("db.playchess.tech"),
    );
  });
});

/** Non-test TypeScript sources of the seed code (prisma/ and seed/). */
function seedSources(): { file: string; src: string }[] {
  return ["prisma", "seed"].flatMap((dir) =>
    readdirSync(path.join(DB_DIR, dir))
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
      .map((f) => ({ file: `${dir}/${f}`, src: readFileSync(path.join(DB_DIR, dir, f), "utf8") })),
  );
}

describe("nothing can widen the target from the environment", () => {
  it("no SEED_TARGET (or any other) switch: the guards read only DIRECT_URL / DATABASE_URL", () => {
    for (const { file, src } of seedSources()) assert.doesNotMatch(src, /SEED_TARGET|DEV_DB_HOSTS/, file);
    for (const f of ["prisma/seed-guards.ts", "seed/target.ts"]) {
      const src = readFileSync(path.join(DB_DIR, f), "utf8");
      const names = new Set([...src.matchAll(/\benv\.([A-Z][A-Z0-9_]*)/g)].map((m) => m[1]!));
      for (const n of names) assert.ok(["DIRECT_URL", "DATABASE_URL"].includes(n), `${f} reads ${n}`);
      assert.doesNotMatch(src, /process\.env\[/, `${f} has no dynamic env read`);
    }
    assert.match(readFileSync(path.join(DB_DIR, "prisma/seed-guards.ts"), "utf8"), /export const DEV_HOST_ALLOWLIST = \/\^ep-fancy-dust-b8b3dp81\(-pooler\)\?/);
  });
});

describe("no seed reaches Clerk (so no sk_live_ key can be used by one)", () => {
  it("seed sources never read CLERK_SECRET_KEY, call the Clerk API or hold a key prefix", () => {
    for (const { file, src } of seedSources()) {
      assert.doesNotMatch(src, /CLERK_SECRET_KEY|api\.clerk\.(com|dev)|sk_live_|sk_test_/, file);
    }
  });
});

describe("every pnpm seed* entry resolves its database through the guard before building a client", () => {
  const pkg = JSON.parse(readFileSync(path.join(DB_DIR, "package.json"), "utf8")) as { scripts: Record<string, string> };
  const entries = Object.entries(pkg.scripts)
    .filter(([name]) => /^seed(:|$)/.test(name))
    .map(([name, cmd]) => ({ name, file: /tsx\s+(\S+\.ts)/.exec(cmd)?.[1] }));

  it("the entries are the known set", () => {
    assert.deepEqual(entries.map((e) => e.name).sort(), ["seed", "seed:bench", "seed:content", "seed:openings", "seed:perf", "seed:public-share", "seed:review", "seed:smoke"]);
  });

  for (const e of entries) {
    it(`${e.name} (${e.file})`, () => {
      assert.ok(e.file, `${e.name} runs a tsx file`);
      const src = readFileSync(path.join(DB_DIR, e.file!), "utf8");
      assert.match(src, /\b(resolveWriteTarget|assertWriteTarget|assertDevTarget|assertFixtureContentTarget)\(/, "calls a write-target guard");
      // A client built from the ambient environment (no datasourceUrl) would write wherever DATABASE_URL points,
      // whatever the guard checked.
      assert.doesNotMatch(src, /createPrismaClient\(\s*\)|new PrismaClient\(\s*\)/, "every client is built from the guarded URL");
    });
  }
});
