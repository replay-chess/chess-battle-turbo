// withPoolBounds (fix-r2, staging 2026-12-04 F2/M3): the web's pooled URL gets an idle-connection lifetime and a socket
// timeout unless it sets them itself; nothing else of the URL changes.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { POOL_BOUNDS, withPoolBounds } from "./client";

const params = (url: string | undefined) => Object.fromEntries(new URL(url!).searchParams);

describe("withPoolBounds", () => {
  it("adds every bound a URL does not set, and keeps the rest of the URL", () => {
    const out = withPoolBounds("postgresql://app:s3cr%40t@pooler.example.test:5432/replay?sslmode=require&pgbouncer=true");
    const u = new URL(out!);
    assert.equal(u.username, "app");
    assert.equal(u.password, "s3cr%40t");
    assert.equal(u.host, "pooler.example.test:5432");
    assert.equal(u.pathname, "/replay");
    assert.deepEqual(params(out), { sslmode: "require", pgbouncer: "true", ...POOL_BOUNDS });
    assert.ok(Number(POOL_BOUNDS.max_idle_connection_lifetime) < 300, "idle connections recycle before the engine's 300 s default");
    assert.ok(Number(POOL_BOUNDS.socket_timeout) > 25, "above account deletion's 25 s statement budget: a live statement is never cut");
  });

  it("never overrides a parameter the URL states", () => {
    const out = withPoolBounds("postgres://u:p@h/db?connection_limit=5&pool_timeout=15&connect_timeout=15&socket_timeout=20");
    const p = params(out);
    assert.equal(p.pool_timeout, "15");
    assert.equal(p.connect_timeout, "15");
    assert.equal(p.socket_timeout, "20");
    assert.equal(p.connection_limit, "5");
    assert.equal(p.max_idle_connection_lifetime, POOL_BOUNDS.max_idle_connection_lifetime);
  });

  it("returns what it cannot read unchanged", () => {
    assert.equal(withPoolBounds(undefined), undefined);
    assert.equal(withPoolBounds(""), "");
    assert.equal(withPoolBounds("not a url"), "not a url");
    assert.equal(withPoolBounds("mysql://u:p@h/db"), "mysql://u:p@h/db");
    const full = "postgresql://u:p@h/db?max_idle_connection_lifetime=1&socket_timeout=1&connect_timeout=1&pool_timeout=1";
    assert.equal(withPoolBounds(full), full, "nothing to add: the very same string");
  });
});
