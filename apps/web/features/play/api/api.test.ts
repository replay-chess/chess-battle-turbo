// features/play/api (phase-09 plan §5.2, §5.4, §7.5): the Idempotency-Key kept in sessionStorage per option hash (inside
// try/catch), the request paths, methods and bodies of CHL-1…5, SP-1…3 and ME-3a/b, the cache writes, and the bundle
// rule (zod schemas reach these modules only through the folded `NODE_ENV` literal; every other contracts value comes
// from a zod-free module).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  challengeAcceptFixture,
  challengeCreateFixture,
  challengePublicFixture,
  prefsFixture,
  shareCreateFixture,
  sharePublicFixture,
} from "@repo/contracts/http/fixtures/p09";
import { QueryClient } from "@tanstack/react-query";
import { ApiError } from "@/lib/api/errors";
import { qk } from "@/lib/api/keys";
import {
  acceptChallengeRequest,
  acceptRetryable,
  acceptWithRetry,
  canonicalOptions,
  cancelChallengeRequest,
  challengeQuery,
  conflictGameRef,
  createChallengeRequest,
  declineChallengeRequest,
  fetchChallenge,
  forgetOptionIdempotencyKey,
  idempotencySlot,
  optionHash,
  optionIdempotencyKey,
  withOptionIntent,
} from "./challenges";
import { fetchPrefs, patchPrefsRequest, prefsQuery, shouldRefetchPrefs } from "./prefs";
import { createPositionShareRequest, fetchSharedPosition, revokePositionShareRequest, shareQuery } from "./shares";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function memoryStore() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    m,
  };
}

const throwingStore = {
  getItem: () => {
    throw new Error("SecurityError: storage is disabled");
  },
  setItem: () => {
    throw new Error("QuotaExceededError");
  },
  removeItem: () => {
    throw new Error("SecurityError: storage is disabled");
  },
};

/** Answers every fetch with one envelope (or a 204) and records what was sent. */
function capture(status: number, body?: unknown) {
  const seen: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    seen.push({ url: String(url), init });
    return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return seen;
}

const header = (init: RequestInit, name: string) => new Headers(init.headers).get(name);

describe("Idempotency-Key per option hash (sessionStorage, try/catch)", () => {
  const options = { startFrom: "start", tc: "5+3", color: "random", rated: true };

  it("canonical options ignore key order and undefined; different options hash apart", () => {
    assert.equal(canonicalOptions({ b: 1, a: [2, { d: undefined, c: 3 }] }), canonicalOptions({ a: [2, { c: 3 }], b: 1 }));
    assert.equal(optionHash(canonicalOptions(options)), optionHash(canonicalOptions({ ...options })));
    assert.match(optionHash("x"), /^[0-9a-f]{16}$/);
    const variants = ["1+0", "2+1", "3+0", "3+2", "5+0", "5+3", "10+0", "15+10", "30+0"].flatMap((tc) =>
      ["white", "random", "black"].flatMap((color) => [true, false].map((rated) => idempotencySlot("challenge", { ...options, tc, color, rated }))),
    );
    assert.equal(new Set(variants).size, variants.length, "every hub option combination has its own slot");
    assert.notEqual(idempotencySlot("challenge", options), idempotencySlot("share", options));
    assert.match(idempotencySlot("challenge", options), /^rc:idem:challenge:[0-9a-f]{16}$/);
  });

  it("reuses the in-flight UUID v4 for the same options until it is forgotten", () => {
    const store = memoryStore();
    const a = optionIdempotencyKey("challenge", options, store);
    assert.match(a, UUID);
    assert.equal(optionIdempotencyKey("challenge", { ...options }, store), a, "a double click or reload during the request replays");
    assert.notEqual(optionIdempotencyKey("challenge", { ...options, tc: "3+2" }, store), a);
    forgetOptionIdempotencyKey("challenge", options, store);
    assert.notEqual(optionIdempotencyKey("challenge", options, store), a, "New Link makes a new link");
  });

  it("fix-r5 F1: a press after an answered one (a created link, or an error) sends a new key", async () => {
    const store = memoryStore();
    const keys: string[] = [];
    await withOptionIntent("challenge", options, async (k) => void keys.push(k), { store });
    await assert.rejects(withOptionIntent("challenge", options, async (k) => (keys.push(k), Promise.reject(new Error("409 already_in_game"))), { store }));
    await withOptionIntent("challenge", options, async (k) => void keys.push(k), { store });
    assert.equal(new Set(keys).size, 3, "never the stored replay of an earlier press");
    assert.equal(store.getItem(idempotencySlot("challenge", options)), null);
  });

  it("ignores a corrupted slot and never throws when storage is blocked", () => {
    const store = memoryStore();
    store.setItem(idempotencySlot("share", { fen: "x" }), "not-a-uuid");
    assert.match(optionIdempotencyKey("share", { fen: "x" }, store), UUID);
    assert.match(optionIdempotencyKey("challenge", options, throwingStore), UUID);
    assert.doesNotThrow(() => forgetOptionIdempotencyKey("challenge", options, throwingStore));
    assert.match(optionIdempotencyKey("challenge", options, null), UUID, "server render / no window");
  });
});

describe("challenge requests (CHL-1…5)", () => {
  it("CHL-1 posts the body with the Idempotency-Key and returns the link", async () => {
    const seen = capture(201, { data: challengeCreateFixture() });
    const body = { startFrom: "start" as const, tc: "5+3" as const, color: "random" as const };
    const data = await createChallengeRequest(body, "0b5f8d0e-5c2b-4c47-9a5b-2a8f6c3d1e70");
    assert.equal(data.code, "8KQ2XM7P");
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.url, "/api/challenges");
    assert.equal(seen[0]!.init.method, "POST");
    assert.equal(header(seen[0]!.init, "Idempotency-Key"), "0b5f8d0e-5c2b-4c47-9a5b-2a8f6c3d1e70");
    assert.deepEqual(JSON.parse(String(seen[0]!.init.body)), body);
  });

  it("CHL-1 retries once with the same key on 409 in_flight", async () => {
    let calls = 0;
    const keys: (string | null)[] = [];
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      calls += 1;
      keys.push(header(init, "Idempotency-Key"));
      if (calls === 1) {
        return new Response(JSON.stringify({ error: { code: "in_flight", message: "busy", retryAfterSec: 0, requestId: "r1" } }), {
          status: 409,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ data: challengeCreateFixture() }), { status: 201, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const data = await createChallengeRequest({ startFrom: "start", tc: "5+3", color: "white" }, "6e1c2f9a-0d3b-4a7e-8f21-9c4b5d6e7f80");
    assert.equal(data.code, "8KQ2XM7P");
    assert.equal(calls, 2);
    assert.deepEqual(keys, ["6e1c2f9a-0d3b-4a7e-8f21-9c4b5d6e7f80", "6e1c2f9a-0d3b-4a7e-8f21-9c4b5d6e7f80"]);
  });

  it("CHL-2 GET, CHL-3 accept, CHL-4 decline and CHL-5 cancel hit the registry paths with the code filled in", async () => {
    let seen = capture(200, { data: challengePublicFixture("open", { start: "legend" }) });
    assert.equal((await fetchChallenge("8KQ2XM7P")).position?.name, "Morphy vs Duke Karl of Brunswick and Count Isouard");
    assert.equal(seen[0]!.url, "/api/challenges/8KQ2XM7P");
    assert.equal(seen[0]!.init.method ?? "GET", "GET");
    seen = capture(200, { data: challengeAcceptFixture() });
    assert.deepEqual(await acceptChallengeRequest("8KQ2XM7P"), challengeAcceptFixture());
    assert.equal(seen[0]!.url, "/api/challenges/8KQ2XM7P/accept");
    assert.equal(seen[0]!.init.method, "POST");
    seen = capture(204);
    await declineChallengeRequest("8KQ2XM7P");
    assert.equal(seen[0]!.url, "/api/challenges/8KQ2XM7P/decline");
    assert.equal(seen[0]!.init.method, "POST");
    seen = capture(204);
    await cancelChallengeRequest("8KQ2XM7P");
    assert.equal(seen[0]!.url, "/api/challenges/8KQ2XM7P");
    assert.equal(seen[0]!.init.method, "DELETE");
  });

  it("a 409 already_started / already_in_game hands back the game ref; anything else does not", async () => {
    capture(409, { error: { code: "conflict", message: "Someone else joined first", details: { reason: "already_started", gameRef: "cm3p9chl0004slzpfriend7g2" }, requestId: "r2" } });
    const err = await acceptChallengeRequest("8KQ2XM7P").catch((e: unknown) => e);
    assert.ok(err instanceof ApiError);
    assert.equal(err.reason, "already_started");
    assert.equal(conflictGameRef(err), "cm3p9chl0004slzpfriend7g2");
    capture(409, { error: { code: "conflict", message: "Your own link", details: { reason: "own_link" }, requestId: "r3" } });
    assert.equal(conflictGameRef(await acceptChallengeRequest("8KQ2XM7P").catch((e: unknown) => e)), null);
    capture(410, { error: { code: "gone", message: "Expired", details: { reason: "expired" }, requestId: "r4" } });
    const gone = await acceptChallengeRequest("8KQ2XM7P").catch((e: unknown) => e);
    assert.ok(gone instanceof ApiError && gone.code === "gone" && gone.reason === "expired");
    assert.equal(conflictGameRef(gone), null);
    assert.equal(conflictGameRef(new Error("x")), null);
  });

  it("regression: staging 2026-12-04 F2 / fix-r3 — accept makes at most two attempts (the hedge, or one retry after a 5xx), never on a 4xx decision", async () => {
    const timeout = new ApiError({ status: 0, code: "timeout", path: "/api/challenges/X/accept" });
    const network = new ApiError({ status: 0, code: "network", path: "/api/challenges/X/accept" });
    const unavailable = new ApiError({ status: 503, code: "unavailable", path: "/api/challenges/X/accept" });
    const inGame = new ApiError({ status: 409, code: "conflict", details: { reason: "already_in_game" }, path: "/api/challenges/X/accept" });
    const gone = new ApiError({ status: 410, code: "gone", details: { reason: "expired" }, path: "/api/challenges/X/accept" });
    assert.deepEqual([timeout, network, unavailable].map(acceptRetryable), [true, true, true]);
    assert.deepEqual([inGame, gone, new Error("x")].map(acceptRetryable), [false, false, false]);

    // fix-r3: the request itself is hedged; the hedge starting is the page's "Still joining…" and no third attempt follows.
    let retries = 0;
    let sends = 0;
    const hedgedThenFailed = await acceptWithRetry("8KQ2XM7P", () => retries++, async (init) => {
      sends++;
      init.onHedge?.();
      throw timeout;
    }).catch((e: unknown) => e);
    assert.equal(hedgedThenFailed, timeout);
    assert.deepEqual([sends, retries], [1, 1], "a hedged call is never sent again");

    // One attempt that got a 5xx: the second attempt then (no hedge on it), and its answer stands.
    const inits: { hedgeAfterMs?: number | null }[] = [];
    retries = 0;
    const data = await acceptWithRetry("8KQ2XM7P", () => retries++, async (init) => {
      inits.push({ hedgeAfterMs: init.hedgeAfterMs });
      if (inits.length === 1) throw unavailable;
      return challengeAcceptFixture();
    });
    assert.deepEqual(data, challengeAcceptFixture());
    assert.equal(retries, 1);
    assert.deepEqual(inits, [{ hedgeAfterMs: undefined }, { hedgeAfterMs: null }]);

    // A decision is shown at once: no retry.
    sends = 0;
    const refused = await acceptWithRetry("8KQ2XM7P", () => retries++, async () => {
      sends++;
      throw inGame;
    }).catch((e: unknown) => e);
    assert.equal(refused, inGame);
    assert.equal(sends, 1);
    // Two failures: the second error is the answer (the page shows "Couldn't accept. Try again.").
    sends = 0;
    const twice = await acceptWithRetry("8KQ2XM7P", undefined, async () => {
      sends++;
      throw sends === 1 ? network : unavailable;
    }).catch((e: unknown) => e);
    assert.equal(twice, unavailable);
    assert.equal(sends, 2);
  });

  it("challengeQuery uses qk.games.challenge and the 10 s CDN window, refetching on focus", () => {
    const q = challengeQuery("8KQ2XM7P");
    assert.deepEqual(q.queryKey, qk.games.challenge("8KQ2XM7P"));
    assert.equal(q.staleTime, 10_000);
    assert.equal(q.refetchOnWindowFocus, true);
  });
});

describe("shared-position requests (SP-1…3)", () => {
  it("SP-1 posts one source with the Idempotency-Key; SP-2 reads; SP-3 deletes", async () => {
    let seen = capture(201, { data: shareCreateFixture() });
    const body = { sourceGameRef: "cm3p9chl0004slzpfriend7g2", sourcePly: 22, note: "What would you play?" };
    assert.equal((await createPositionShareRequest(body, "3f0c9b1e-7a6d-4e25-b8c1-0d2e3f4a5b6c")).code, "8kq2xh4m");
    assert.equal(seen[0]!.url, "/api/shared-positions");
    assert.equal(seen[0]!.init.method, "POST");
    assert.equal(header(seen[0]!.init, "Idempotency-Key"), "3f0c9b1e-7a6d-4e25-b8c1-0d2e3f4a5b6c");
    assert.deepEqual(JSON.parse(String(seen[0]!.init.body)), body);
    seen = capture(200, { data: sharePublicFixture("practice") });
    assert.equal((await fetchSharedPosition("8kq2xh4m")).title, "Morphy vs Duke Karl of Brunswick and Count Isouard, 1858");
    assert.equal(seen[0]!.url, "/api/shared-positions/8kq2xh4m");
    seen = capture(204);
    await revokePositionShareRequest("8kq2xh4m");
    assert.equal(seen[0]!.url, "/api/shared-positions/8kq2xh4m");
    assert.equal(seen[0]!.init.method, "DELETE");
  });

  it("shareQuery: qk.shares.detail, 5 min stale, no focus refetch", () => {
    const q = shareQuery("8kq2xh4m");
    assert.deepEqual(q.queryKey, ["shares", "8kq2xh4m"]);
    assert.equal(q.staleTime, 300_000);
    assert.equal(q.refetchOnWindowFocus, false);
  });
});

describe("preferences (ME-3a/b)", () => {
  it("GET and PATCH /api/me/preferences with the patch body; the query is qk.prefs()", async () => {
    let seen = capture(200, { data: prefsFixture("fresh") });
    assert.equal((await fetchPrefs()).version, 0);
    assert.equal(seen[0]!.url, "/api/me/preferences");
    seen = capture(200, { data: prefsFixture("saved") });
    const body = { patch: { play: { tc: "5+3" as const, botStrength: null } }, baseVersion: 11 };
    assert.equal((await patchPrefsRequest(body)).version, 12);
    assert.equal(seen[0]!.init.method, "PATCH");
    assert.deepEqual(JSON.parse(String(seen[0]!.init.body)), body);
    const q = prefsQuery();
    assert.deepEqual(q.queryKey, qk.prefs());
    assert.equal(q.staleTime, 300_000);
  });

  it("a prefs:updated event refetches only a tab with an older (or no) version", () => {
    assert.equal(shouldRefetchPrefs(11, 12), true);
    assert.equal(shouldRefetchPrefs(12, 12), false, "the PATCHing device never refetches its own change");
    assert.equal(shouldRefetchPrefs(13, 12), false);
    assert.equal(shouldRefetchPrefs(null, 1), true);
    assert.equal(shouldRefetchPrefs(undefined, 1), true);
  });

  it("the cache keys are the plan's", () => {
    const client = new QueryClient();
    client.setQueryData(qk.prefs(), prefsFixture("saved"));
    assert.deepEqual(qk.prefs(), ["prefs"]);
    assert.equal(client.getQueryData<{ version: number }>(["prefs"])?.version, 12);
  });
});

describe("bundle rule: zod only through the folded NODE_ENV literal", () => {
  const SCHEMA_MODULES = new Set(["@repo/contracts/http/challenges", "@repo/contracts/http/position-share", "@repo/contracts/http/preferences"]);
  const ZOD_FREE = new Set(["@repo/contracts/http/play-paths", "@repo/contracts/http/endpoint"]);

  for (const file of ["challenges.ts", "shares.ts", "prefs.ts"]) {
    it(`${file}`, () => {
      // Code only: comment lines may name what they explain.
      const src = readFileSync(path.join(HERE, file), "utf8")
        .split("\n")
        .filter((line) => !/^\s*(\/\/|\*|\/\*\*)/.test(line))
        .join("\n");
      assert.equal(/from "zod"/.test(src), false, "no direct zod import");
      assert.equal(/devSchema\(/.test(src), false, "devSchema() keeps the import alive (lib/api/schema.ts)");
      for (const m of src.matchAll(/^import (type )?\{([^}]*)\} from "(@repo\/contracts\/[^"]+)";/gm)) {
        const [, isType, names, from] = m as unknown as [string, string | undefined, string, string];
        if (isType) continue;
        if (ZOD_FREE.has(from)) continue;
        assert.ok(SCHEMA_MODULES.has(from), `${file}: value import from ${from}`);
        for (const spec of names.split(",").map((s) => s.trim()).filter(Boolean)) {
          const local = spec.includes(" as ") ? spec.split(" as ")[1]!.trim() : spec;
          const uses = src.split(new RegExp(`\\b${local}\\b`)).length - 2; // minus the import itself
          const folded = src.split(`process.env.NODE_ENV === "production" ? undefined : ${local}`).length - 1;
          assert.ok(uses > 0, `${file}: ${local} is imported but unused`);
          assert.equal(folded, uses, `${file}: ${local} is used outside the folded NODE_ENV literal`);
        }
      }
    });
  }
});
