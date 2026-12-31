// Launch host guard (phase-13 plan §6.5, §7.12; P13-D1). No connection is ever made here: hosts only.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  LaunchGuardError,
  WINDOW_CONSENT_FLAG,
  allowedHosts,
  assertDbTargetAllowed,
  assertDistinctDatabases,
  assertLiveReadsAllowed,
  describeDbTarget,
  isNeonHost,
} from "./guard";

const SECRET = "s3cr3t-pa55";
const db = (host: string, extra = "") => `postgresql://owner:${SECRET}@${host}/neondb${extra}`;
const PROD = "ep-shiny-shape-b8lvr0f5.c-14.us-east-1.aws.neon.tech";
const OLD = "ep-noisy-cake-a55zbrl9.us-east-2.aws.neon.tech";
const noArgs: string[] = [];

/** Every refusal names no credential and no full URL. */
function refuses(fn: () => unknown, pattern: RegExp): void {
  assert.throws(fn, (e: unknown) => {
    assert.ok(e instanceof LaunchGuardError, String(e));
    assert.match(e.message, pattern);
    assert.ok(!e.message.includes(SECRET), "the password must never appear");
    assert.ok(!e.message.includes("postgresql://"), "the URL must never appear");
    return true;
  });
}

describe("assertDbTargetAllowed", () => {
  it("loopback is always allowed, whatever the lists say", () => {
    for (const h of ["127.0.0.1:56900", "localhost:5432", "[::1]:5432", "LOCALHOST"]) {
      assert.equal(assertDbTargetAllowed(db(h), { env: {}, argv: noArgs }).kind, "loopback");
    }
  });

  it("an unlisted remote host is refused (host printed, URL not)", () => {
    refuses(() => assertDbTargetAllowed(db("db.example.com"), { env: {}, argv: noArgs }), /db\.example\.com is not loopback and not listed/);
  });

  it("a listed non-Neon host is allowed through the list that names it, exact match only", () => {
    const env = { LAUNCH_ALLOWED_HOSTS: " db.example.com , other.example.com" };
    assert.deepEqual(assertDbTargetAllowed(db("DB.example.com:5432"), { env, argv: noArgs }), { host: "db.example.com", kind: "listed", via: "LAUNCH_ALLOWED_HOSTS" });
    refuses(() => assertDbTargetAllowed(db("x.db.example.com"), { env, argv: noArgs }), /not listed/);
    refuses(() => assertDbTargetAllowed(db("db.example.com.evil.io"), { env, argv: noArgs }), /not listed/);
    const backfill = { BACKFILL_ALLOWED_HOSTS: "db.example.com" };
    assert.equal(assertDbTargetAllowed(db("db.example.com"), { env: backfill, argv: noArgs }).via, "BACKFILL_ALLOWED_HOSTS");
    refuses(() => assertDbTargetAllowed(db("db.example.com"), { env: backfill, argv: noArgs, lists: ["LAUNCH_ALLOWED_HOSTS"] }), /not listed in LAUNCH_ALLOWED_HOSTS/);
  });

  it("*.neon.tech needs BOTH an explicit listing and the window consent flag", () => {
    refuses(() => assertDbTargetAllowed(db(PROD), { env: {}, argv: [WINDOW_CONSENT_FLAG] }), /not listed/);
    const env = { BACKFILL_ALLOWED_HOSTS: PROD };
    refuses(() => assertDbTargetAllowed(db(PROD), { env, argv: noArgs }), /Neon host.*--i-am-in-the-window/);
    refuses(() => assertDbTargetAllowed(db(PROD), { env, argv: ["--i-am-in-the-window=yes"] }), /Neon host/);
    assert.deepEqual(assertDbTargetAllowed(db(PROD), { env, argv: ["--apply", WINDOW_CONSENT_FLAG] }), { host: PROD, kind: "neon-window", via: "BACKFILL_ALLOWED_HOSTS" });
    // Listing the production host never admits the old project (or the pooler of the same endpoint).
    refuses(() => assertDbTargetAllowed(db(OLD), { env, argv: [WINDOW_CONSENT_FLAG] }), /not listed/);
    refuses(() => assertDbTargetAllowed(db(PROD.replace("b8lvr0f5", "b8lvr0f5-pooler")), { env, argv: [WINDOW_CONSENT_FLAG] }), /not listed/);
  });

  it("refuses a ?host= / hostaddr override, other protocols, and unparsable or empty URLs without echoing them", () => {
    refuses(() => assertDbTargetAllowed(db("127.0.0.1:5432", `?host=${PROD}`), { env: {}, argv: noArgs }), /host\/hostaddr query parameter/);
    refuses(() => assertDbTargetAllowed(db("127.0.0.1:5432", "?hostaddr=10.0.0.1"), { env: {}, argv: noArgs }), /hostaddr/);
    refuses(() => assertDbTargetAllowed(`mysql://u:${SECRET}@127.0.0.1/x`, { env: {}, argv: noArgs }), /protocol mysql:/);
    refuses(() => assertDbTargetAllowed(`not a url ${SECRET}`, { env: {}, argv: noArgs, label: "PROD_DIRECT_URL" }), /PROD_DIRECT_URL does not parse \(value not printed\)/);
    refuses(() => assertDbTargetAllowed(undefined, { env: {}, argv: noArgs, label: "OLD_DIRECT_URL" }), /OLD_DIRECT_URL is empty/);
    refuses(() => assertDbTargetAllowed("  ", { env: {}, argv: noArgs }), /is empty/);
  });

  it("reads process.env and process.argv by default", () => {
    const saved = process.env.LAUNCH_ALLOWED_HOSTS;
    process.env.LAUNCH_ALLOWED_HOSTS = "db.example.com";
    try {
      assert.equal(assertDbTargetAllowed(db("db.example.com")).kind, "listed");
    } finally {
      if (saved === undefined) delete process.env.LAUNCH_ALLOWED_HOSTS;
      else process.env.LAUNCH_ALLOWED_HOSTS = saved;
    }
  });
});

describe("assertLiveReadsAllowed", () => {
  it("loopback HTTP is always allowed (local fakes)", () => {
    assert.equal(assertLiveReadsAllowed("http://127.0.0.1:6925/api/v1/key", { env: {} }).kind, "loopback");
  });

  it("a live host needs LAUNCH_LIVE_READS=1 AND the host in LAUNCH_ALLOWED_HOSTS", () => {
    const url = "https://www.playchess.tech/sitemap.xml";
    refuses(() => assertLiveReadsAllowed(url, { env: { LAUNCH_ALLOWED_HOSTS: "www.playchess.tech" } }), /LAUNCH_LIVE_READS=1/);
    refuses(() => assertLiveReadsAllowed(url, { env: { LAUNCH_LIVE_READS: "true", LAUNCH_ALLOWED_HOSTS: "www.playchess.tech" } }), /LAUNCH_LIVE_READS=1/);
    refuses(() => assertLiveReadsAllowed(url, { env: { LAUNCH_LIVE_READS: "1" } }), /not listed in LAUNCH_ALLOWED_HOSTS/);
    // BACKFILL_ALLOWED_HOSTS never admits an HTTP read.
    refuses(() => assertLiveReadsAllowed(url, { env: { LAUNCH_LIVE_READS: "1", BACKFILL_ALLOWED_HOSTS: "www.playchess.tech" } }), /not listed/);
    assert.equal(assertLiveReadsAllowed(url, { env: { LAUNCH_LIVE_READS: "1", LAUNCH_ALLOWED_HOSTS: "www.playchess.tech" } }).host, "www.playchess.tech");
  });

  it("refuses non-HTTP protocols", () => {
    refuses(() => assertLiveReadsAllowed(db("127.0.0.1"), { env: {} }), /protocol postgresql:/);
    refuses(() => assertLiveReadsAllowed("file:///etc/passwd", { env: {} }), /protocol file:/);
  });
});

describe("helpers", () => {
  it("allowedHosts splits, trims, lower-cases and drops blanks", () => {
    assert.deepEqual(allowedHosts(" A.example.com,, b.example.com ,"), ["a.example.com", "b.example.com"]);
    assert.deepEqual(allowedHosts(undefined), []);
  });

  it("isNeonHost matches neon.tech and its subdomains only", () => {
    assert.equal(isNeonHost(PROD), true);
    assert.equal(isNeonHost("NEON.TECH"), true);
    assert.equal(isNeonHost("neon.tech.example.com"), false);
    assert.equal(isNeonHost("notneon.tech"), false);
  });

  it("assertDistinctDatabases compares host, port and database", () => {
    assert.doesNotThrow(() => assertDistinctDatabases(db("127.0.0.1:56900").replace("neondb", "oldprod"), db("127.0.0.1:56900").replace("neondb", "newprod")));
    refuses(() => assertDistinctDatabases(db("127.0.0.1:5432"), db("127.0.0.1")), /same database/);
    assert.doesNotThrow(() => assertDistinctDatabases(db("127.0.0.1:5432"), db("127.0.0.1:5433")));
  });

  it("describeDbTarget prints host/db only", () => {
    const d = describeDbTarget(db("127.0.0.1:56900", "?sslmode=require"));
    assert.equal(d, "127.0.0.1:56900/neondb");
  });
});
