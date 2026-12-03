// lib/p10/env.server.ts (phase-10 plan §7.10, §7.11; build plan WP0-CONTRACTS): every P10 web env read, its defaults,
// its refusals and that no message carries a value. The keys below are generated per run, never real ones.
import "../../test/helpers/server-only-stub";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { describe, it } from "node:test";

const { P10EnvError, P10_SECRET_MIN_LENGTH, describeP10WebEnv, p10WebEnv, parseAccountDataKeys } = await import("./env.server");

/** A real uncompressed P-256 public key as base64url (what `web-push generate-vapid-keys` prints). */
function vapidKey(): string {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  return Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]).toString("base64url");
}

const SECRET = randomBytes(32).toString("hex");
const KEY = (n = 32) => randomBytes(n).toString("base64");
const R2 = { R2_ACCOUNT_ID: "abc123def456", R2_ACCESS_KEY_ID: "test-access-id", R2_SECRET_ACCESS_KEY: SECRET };
const HOOKS = { NEXT_PUBLIC_APP_ENV: "test", ALLOW_TEST_HOOKS: "1" };

function refused(env: Record<string, string>, message: RegExp) {
  assert.throws(() => p10WebEnv(env), (e: unknown) => {
    assert.ok(e instanceof P10EnvError);
    assert.match(e.message, message);
    for (const [name, value] of Object.entries(env)) {
      if (["NEXT_PUBLIC_APP_ENV", "APP_ENV", "ALLOW_TEST_HOOKS"].includes(name)) continue;
      assert.ok(!e.message.includes(value), `never echoes ${name}`);
    }
    return true;
  });
}

describe("p10WebEnv()", () => {
  it("an empty environment: everything off, pause mode defer", () => {
    const s = p10WebEnv({});
    assert.deepEqual(s, {
      vapidPublicKey: null,
      unsubscribeSecret: null,
      pushClickSecret: null,
      r2: null,
      mediaUrl: null,
      accountDataKeys: [],
      pauseMode: "defer",
    });
    assert.deepEqual(describeP10WebEnv(s), {
      push: "off",
      unsubscribe: "off",
      pushClick: "off",
      r2: "off",
      privateBucket: "unset",
      mediaUrl: "unset",
      accountDataKeys: "0",
      pauseMode: "defer",
    });
  });

  it("reads every name", () => {
    const vapid = vapidKey();
    const k1 = KEY();
    const k2 = KEY();
    const s = p10WebEnv({
      NEXT_PUBLIC_VAPID_PUBLIC_KEY: vapid,
      UNSUBSCRIBE_SECRET: SECRET,
      PUSH_CLICK_SECRET: `${SECRET}x`,
      ...R2,
      R2_BUCKET: "replay-chess-media",
      R2_PRIVATE_BUCKET: "replay-chess-private",
      NEXT_PUBLIC_MEDIA_URL: "https://media.playchess.tech/",
      ACCOUNT_DATA_KEYS: `k2:${k2}, k1:${k1}`,
      PAUSE_MODE: "off",
    });
    assert.equal(s.vapidPublicKey, vapid);
    assert.equal(s.unsubscribeSecret, SECRET);
    assert.equal(s.pushClickSecret, `${SECRET}x`);
    assert.deepEqual(s.r2, {
      accountId: "abc123def456",
      accessKeyId: "test-access-id",
      secretAccessKey: SECRET,
      bucket: "replay-chess-media",
      privateBucket: "replay-chess-private",
      endpoint: "https://abc123def456.r2.cloudflarestorage.com",
    });
    assert.equal(s.mediaUrl, "https://media.playchess.tech");
    assert.deepEqual(s.accountDataKeys.map((k) => k.kid), ["k2", "k1"], "the first key seals");
    assert.deepEqual(s.accountDataKeys[0]!.key, Buffer.from(k2, "base64"));
    assert.equal(s.pauseMode, "off");
    const described = JSON.stringify(describeP10WebEnv(s));
    for (const v of [vapid, SECRET, k1, k2, "test-access-id"]) assert.ok(!described.includes(v), "describe never prints a value");
  });

  it("PAUSE_MODE: defer by default and for anything unknown; the plan's `dodo` is `provider`", () => {
    assert.equal(p10WebEnv({ PAUSE_MODE: "defer" }).pauseMode, "defer");
    assert.equal(p10WebEnv({ PAUSE_MODE: "provider" }).pauseMode, "provider");
    assert.equal(p10WebEnv({ PAUSE_MODE: "DODO" }).pauseMode, "provider");
    assert.equal(p10WebEnv({ PAUSE_MODE: "later" }).pauseMode, "defer");
  });

  it("R2_ENDPOINT (test hook r2-endpoint): the fake only where the hooks are honoured, inert everywhere else", () => {
    const fake = "http://127.0.0.1:5024";
    const real = "https://abc123def456.r2.cloudflarestorage.com";
    assert.equal(p10WebEnv({ ...HOOKS, ...R2, R2_ENDPOINT: fake })!.r2!.endpoint, fake);
    assert.equal(describeP10WebEnv(p10WebEnv({ ...HOOKS, ...R2, R2_ENDPOINT: fake })).r2, "fake");
    // A dev deploy without ALLOW_TEST_HOOKS, and prod-guard's production build with every hook set, ignore it.
    assert.equal(p10WebEnv({ NEXT_PUBLIC_APP_ENV: "dev", ...R2, R2_ENDPOINT: fake }).r2!.endpoint, real);
    assert.equal(p10WebEnv({ NEXT_PUBLIC_APP_ENV: "production", ALLOW_TEST_HOOKS: "1", ...R2, R2_ENDPOINT: fake }).r2!.endpoint, real);
    assert.equal(p10WebEnv({ NEXT_PUBLIC_APP_ENV: "production", ALLOW_TEST_HOOKS: "1", ...R2, R2_ENDPOINT: "not a url" }).r2!.endpoint, real);
    assert.equal(p10WebEnv({ ...HOOKS, APP_ENV: "production", ...R2, R2_ENDPOINT: fake }).r2!.endpoint, real);
    refused({ ...HOOKS, ...R2, R2_ENDPOINT: "ftp://x" }, /R2_ENDPOINT must be http/);
  });

  it("refuses malformed values without echoing them", () => {
    refused({ UNSUBSCRIBE_SECRET: "short-secret-value" }, new RegExp(`UNSUBSCRIBE_SECRET must be at least ${P10_SECRET_MIN_LENGTH}`));
    refused({ PUSH_CLICK_SECRET: "x".repeat(P10_SECRET_MIN_LENGTH - 1) }, /PUSH_CLICK_SECRET must be at least/);
    refused({ NEXT_PUBLIC_VAPID_PUBLIC_KEY: "not+base64url/" }, /unpadded base64url/);
    refused({ NEXT_PUBLIC_VAPID_PUBLIC_KEY: Buffer.alloc(65, 1).toString("base64url") }, /65-byte uncompressed P-256/);
    refused({ NEXT_PUBLIC_VAPID_PUBLIC_KEY: randomBytes(32).toString("base64url") }, /65-byte uncompressed P-256/);
    refused({ R2_ACCOUNT_ID: "abc123def456", R2_ACCESS_KEY_ID: "test-access-id" }, /go together/);
    refused({ ...R2, R2_ACCOUNT_ID: "abc/def" }, /R2_ACCOUNT_ID must be the account id/);
    refused({ NEXT_PUBLIC_MEDIA_URL: "media.playchess.tech" }, /NEXT_PUBLIC_MEDIA_URL is not a URL/);
    refused({ NEXT_PUBLIC_MEDIA_URL: "https://user:pw@media.example" }, /must not carry credentials/);
  });
});

describe("parseAccountDataKeys()", () => {
  it("parses the ring and refuses bad entries by position", () => {
    assert.deepEqual(parseAccountDataKeys(null), []);
    assert.equal(parseAccountDataKeys(`a1:${KEY()}`).length, 1);
    assert.throws(() => parseAccountDataKeys(`A1:${KEY()}`), /entry 1: the kid/);
    assert.throws(() => parseAccountDataKeys(`a1:${KEY()},b:${KEY(16)}`), /entry 2: the key must be 32 bytes/);
    assert.throws(() => parseAccountDataKeys(`a1:${KEY()},a1:${KEY()}`), /entry 2: duplicate kid/);
    assert.throws(() => parseAccountDataKeys("a1:***"), /entry 1: the key is not base64/);
    assert.throws(() => parseAccountDataKeys(KEY()), /entry 1: the kid/);
  });
});
