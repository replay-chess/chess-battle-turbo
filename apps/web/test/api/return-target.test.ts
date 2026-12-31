// GET /api/return-target contract, no database (phase-11 plan §12.2 "GET /api/return-target", §7.3 A2, D23): 204 for
// unsafe paths (never a 4xx), the public-static cache headers on 200 and on 204, no Set-Cookie, no viewer and no auth
// read; private paths (`/game/<ref>`, `/review/<ref>`, `/t/<slug>`) answer a fixed `page` label with no FEN and
// 0 statements; `?path=/x?utm=1` and `?path=/x` give the same body; a path over 512 is the contract's 400. The
// catalogue lookups on real rows are in return-target.contract.int.test.ts.
import assert from "node:assert/strict";
import * as nodeModule from "node:module";
import { after, before, describe, it } from "node:test";
import { ReturnTarget, RETURN_TARGET_S_MAXAGE } from "@repo/contracts/http/return-target";
import { returnTargetEndpoints } from "@repo/contracts/http/registry";
import { installTestDeps, jsonOf, noParams, request, type Recorded } from "../helpers/route-harness";
import { routeStatements } from "../helpers/query-counter";

// Phase 11 routes answer only with their switch on (lib/p11/api-gate.ts, FIX-1): on here; the off case is tested below.
process.env.NEXT_PUBLIC_PUBLIC_V3 = "on";

// The catalogue adapter starts with `import "server-only"`, which only Next.js resolves. Stub it first.
const STUB = "data:text/javascript,export%20%7B%7D";
nodeModule.registerHooks({
  resolve: (specifier, context, next) => (specifier === "server-only" ? { url: STUB, shortCircuit: true } : next(specifier, context)),
});

type Get = (req: ReturnType<typeof request>, rc: ReturnType<typeof noParams>) => Promise<Response>;
let GET: Get;
let recorded: Recorded;
let restore: () => void;

const call = (path: string, headers?: Record<string, string>) =>
  GET(request(`/api/return-target?path=${encodeURIComponent(path)}`, { headers }), noParams());

describe("GET /api/return-target (plan §12.2)", () => {
  before(async () => {
    ({ recorded, restore } = installTestDeps());
    ({ GET } = (await import("@/app/api/return-target/route")) as unknown as { GET: Get });
  });
  after(() => restore());

  it("NEXT_PUBLIC_PUBLIC_V3 off: 404 not_found, the same as an unknown /api path", async () => {
    process.env.NEXT_PUBLIC_PUBLIC_V3 = "off";
    try {
      const res = await call("/home");
      assert.equal(res.status, 404);
      assert.equal(res.headers.get("cache-control"), "private, no-store");
      assert.equal(((await res.json()) as { error: { code: string } }).error.code, "not_found");
    } finally {
      process.env.NEXT_PUBLIC_PUBLIC_V3 = "on";
    }
  });

  it("is the registry entry (public, public-static, tag catalog)", async () => {
    const mod = (await import("@/app/api/return-target/route")) as unknown as { GET: { spec: unknown } };
    const spec = mod.GET.spec as typeof returnTargetEndpoints.get;
    assert.equal(spec.id, "returnTarget.get");
    assert.equal(spec.auth, "public");
    assert.equal(spec.cache, "public-static");
    assert.deepEqual(spec.publicStatic, returnTargetEndpoints.get.publicStatic);
  });

  it("204 for every unsafe path, with the CDN headers and no cookie", async () => {
    for (const p of ["//evil.com", "https://evil.com", "/\\evil.com", "/%2F%2Fevil.com", "javascript:alert(1)", "/sign-in", "/api/me", "/admin", "/@evil.com", "/dev/ui"]) {
      const res = await call(p);
      assert.equal(res.status, 204, p);
      assert.equal(await res.text(), "");
      assert.match(res.headers.get("vercel-cdn-cache-control") ?? "", new RegExp(`s-maxage=${RETURN_TARGET_S_MAXAGE}`), p);
      assert.match(res.headers.get("cache-control") ?? "", /^public/, p);
      assert.equal(res.headers.get("set-cookie"), null);
    }
  });

  it("private paths: a fixed page label, no FEN, 0 statements, no auth or viewer read", async () => {
    const before = { auth: recorded.authCalls, viewer: recorded.viewerCalls };
    for (const [p, verb] of [
      ["/game/cm3x9q2k10001", "open"],
      ["/review/cm3x9q2k10001", "review"],
      ["/review/doesnotexist", "review"],
    ] as const) {
      const res = await call(p);
      assert.equal(res.status, 200, p);
      const body = await jsonOf(res);
      assert.deepEqual(body.data, { kind: "page", verb, label: "your game" });
      assert.equal(ReturnTarget.safeParse(body.data).success, true);
      assert.equal(routeStatements(recorded), 0, p);
    }
    const t = await jsonOf(await call("/t/spring-open"));
    assert.deepEqual(t.data, { kind: "page", verb: "join", label: "a tournament" });
    assert.equal(routeStatements(recorded), 0);
    assert.deepEqual({ auth: recorded.authCalls, viewer: recorded.viewerCalls }, before, "a public route reads no session");
  });

  it("static pages answer their labels with 0 statements; P9 paths are 204", async () => {
    assert.deepEqual((await jsonOf(await call("/train/bank"))).data, { kind: "page", verb: "open", label: "your Mistake Bank" });
    assert.equal(routeStatements(recorded), 0);
    assert.equal((await call("/join/abc123")).status, 204);
    assert.equal((await call("/s/abc123")).status, 204);
  });

  it("the query and hash never change the answer", async () => {
    const a = await (await call("/review/cabc?ply=12#m")).text();
    const b = await (await call("/review/cabc")).text();
    assert.equal(a, b);
  });

  it("a request carrying a session cookie gets byte-identical output", async () => {
    const plain = await (await call("/train")).text();
    const withCookie = await (await call("/train", { cookie: "__session=eyJhbGciOiJSUzI1NiJ9.e30.x; __client_uat=1763500000" })).text();
    assert.equal(withCookie, plain);
  });

  it("a path longer than the contract allows is the wrapper's 400", async () => {
    const res = await call(`/play/${"a".repeat(600)}`);
    assert.equal(res.status, 400);
  });
});
