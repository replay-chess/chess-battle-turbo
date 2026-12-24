import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { afterEach, describe, it } from "node:test";
import { appleSignInConfig } from "@/lib/billing/stores/config";
import { setStoreFetchForTests } from "@/lib/billing/stores/http";
import { revokeAppleSignIn } from "./apple-signin";

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const env = {
  APPLE_SIGNIN_CLIENT_ID: "tech.playchess.app",
  APPLE_SIGNIN_TEAM_ID: "TEAM123456",
  APPLE_SIGNIN_KEY_ID: "KEY1234567",
  APPLE_SIGNIN_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
};
const config = appleSignInConfig(env)!;
const at = new Date("2026-12-25T10:00:00Z");
const json = (status: number, body: unknown) => new Response(body === null ? null : JSON.stringify(body), { status });

type Call = { path: string; form: URLSearchParams };
/** Answers each call from the queue; records what was asked. */
function apple(...answers: (Response | Error)[]): Call[] {
  const calls: Call[] = [];
  setStoreFetchForTests(async (url, init) => {
    calls.push({ path: new URL(url).pathname, form: new URLSearchParams(String(init.body)) });
    const next = answers.shift();
    if (!next) throw new Error("unexpected call");
    if (next instanceof Error) throw next;
    return next;
  });
  return calls;
}
const run = (code = "c0de") => revokeAppleSignIn(code, config, { now: () => at, wait: async () => undefined });

describe("Sign in with Apple revocation at account deletion", () => {
  afterEach(() => void setStoreFetchForTests(null));

  it("exchanges the code, then revokes the refresh token, with a client secret Apple can verify", async () => {
    const calls = apple(json(200, { access_token: "a", refresh_token: "r", id_token: "x" }), json(200, null));
    assert.deepEqual(await run(), { outcome: "revoked", reason: null });
    assert.deepEqual(calls.map((c) => c.path), ["/auth/token", "/auth/revoke"]);
    assert.deepEqual([calls[0]!.form.get("grant_type"), calls[0]!.form.get("code"), calls[0]!.form.get("client_id")], ["authorization_code", "c0de", "tech.playchess.app"]);
    assert.deepEqual([calls[1]!.form.get("token"), calls[1]!.form.get("token_type_hint")], ["r", "refresh_token"]);
    const [h, p, s] = calls[0]!.form.get("client_secret")!.split(".") as [string, string, string];
    const ok = verify("sha256", Buffer.from(`${h}.${p}`), { key: createPublicKey(publicKey.export({ type: "spki", format: "pem" })), dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url"));
    assert.equal(ok, true);
    assert.equal(JSON.parse(Buffer.from(h, "base64url").toString()).kid, "KEY1234567");
    const claims = JSON.parse(Buffer.from(p, "base64url").toString());
    assert.deepEqual(claims, { iss: "TEAM123456", iat: at.getTime() / 1000, exp: at.getTime() / 1000 + 300, aud: "https://appleid.apple.com", sub: "tech.playchess.app" });
  });

  it("a used or foreign code is refused once, without a retry", async () => {
    const calls = apple(json(400, { error: "invalid_grant" }));
    assert.deepEqual(await run(), { outcome: "code_refused", reason: "invalid_grant" });
    assert.equal(calls.length, 1);
  });

  it("no answer is tried three times in all; the revoke too", async () => {
    const calls = apple(new Error("reset"), json(200, { refresh_token: "r" }), json(503, null), json(200, null));
    assert.deepEqual(await run(), { outcome: "revoked", reason: null });
    assert.deepEqual(calls.map((c) => c.path), ["/auth/token", "/auth/token", "/auth/revoke", "/auth/revoke"]);
    const dead = apple(new Error("a"), new Error("b"), new Error("c"));
    assert.deepEqual(await run(), { outcome: "failed", reason: "unavailable" });
    assert.equal(dead.length, 3);
  });

  it("a wrong set-up fails with Apple's code; an answer without a token is a failure", async () => {
    apple(json(400, { error: "invalid_client" }));
    assert.deepEqual(await run(), { outcome: "failed", reason: "invalid_client" });
    apple(json(200, {}));
    assert.deepEqual(await run(), { outcome: "failed", reason: "no_token" });
  });

  it("not configured: no config; half configured: a config error, never a silent skip", () => {
    assert.equal(appleSignInConfig({}), null);
    assert.throws(() => appleSignInConfig({ APPLE_SIGNIN_CLIENT_ID: "x" }));
  });
});
