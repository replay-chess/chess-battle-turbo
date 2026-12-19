import { test } from "node:test";
import assert from "node:assert/strict";
import {
  adminHealthTimeoutMs,
  testHooksEnabled,
  TOURNAMENT_MAX_PLAYERS_DEFAULT,
  TournamentInviteSecretError,
  tournamentInviteSecret,
  tournamentInviteSecretConfigured,
  tournamentMaxPlayers,
} from "./env-server";

test("testHooksEnabled ignores VERCEL_ENV (dev deploys with VERCEL_ENV=production)", () => {
  assert.equal(
    testHooksEnabled({ VERCEL_ENV: "production", NEXT_PUBLIC_APP_ENV: "dev", ALLOW_TEST_HOOKS: "1" }),
    true,
  );
});

test("testHooksEnabled is off on production even with ALLOW_TEST_HOOKS=1", () => {
  assert.equal(testHooksEnabled({ NEXT_PUBLIC_APP_ENV: "production", ALLOW_TEST_HOOKS: "1" }), false);
});

test("testHooksEnabled is off when nothing is set", () => {
  assert.equal(testHooksEnabled({}), false);
});

test("testHooksEnabled needs ALLOW_TEST_HOOKS=1 in dev", () => {
  assert.equal(testHooksEnabled({ NEXT_PUBLIC_APP_ENV: "dev" }), false);
  assert.equal(testHooksEnabled({ NEXT_PUBLIC_APP_ENV: "dev", ALLOW_TEST_HOOKS: "true" }), false);
  assert.equal(testHooksEnabled({ NEXT_PUBLIC_APP_ENV: "dev", ALLOW_TEST_HOOKS: "0" }), false);
});

test("testHooksEnabled is on in test with ALLOW_TEST_HOOKS=1", () => {
  assert.equal(testHooksEnabled({ NEXT_PUBLIC_APP_ENV: "test", ALLOW_TEST_HOOKS: "1" }), true);
});

test("testHooksEnabled rejects unknown app envs", () => {
  assert.equal(testHooksEnabled({ NEXT_PUBLIC_APP_ENV: "staging", ALLOW_TEST_HOOKS: "1" }), false);
  assert.equal(testHooksEnabled({ NEXT_PUBLIC_APP_ENV: "", ALLOW_TEST_HOOKS: "1" }), false);
});

// ── Phase 12 (phase-12 plan §7.10, D12-18) ──────────────────────────────────────────────────────────────────────────

test("tournamentInviteSecret: required, at least 32 characters, never echoed in the error", () => {
  // Built, not a literal: a 32-character random-looking string trips the public repo's gitleaks gate (generic-api-key).
  const secret = "unit-test-only-".padEnd(32, "x");
  assert.equal(tournamentInviteSecret({ TOURNAMENT_INVITE_SECRET: secret }), secret);
  assert.equal(tournamentInviteSecret({ TOURNAMENT_INVITE_SECRET: ` ${secret} ` }), secret);
  assert.throws(() => tournamentInviteSecret({}), (e: Error) => e instanceof TournamentInviteSecretError && /not set/.test(e.message));
  assert.throws(
    () => tournamentInviteSecret({ TOURNAMENT_INVITE_SECRET: "short-secret-value" }),
    (e: Error) => e instanceof TournamentInviteSecretError && /at least 32/.test(e.message) && !e.message.includes("short-secret-value"),
  );
  assert.equal(tournamentInviteSecretConfigured({ TOURNAMENT_INVITE_SECRET: secret }), true);
  assert.equal(tournamentInviteSecretConfigured({ TOURNAMENT_INVITE_SECRET: "x".repeat(31) }), false);
  assert.equal(tournamentInviteSecretConfigured({}), false);
});

test("tournamentMaxPlayers: 64 by default, 2…256, an invalid value falls back to the default", () => {
  assert.equal(tournamentMaxPlayers({}), 64);
  assert.equal(TOURNAMENT_MAX_PLAYERS_DEFAULT, 64);
  assert.equal(tournamentMaxPlayers({ TOURNAMENT_MAX_PLAYERS: "256" }), 256);
  assert.equal(tournamentMaxPlayers({ TOURNAMENT_MAX_PLAYERS: "2" }), 2);
  assert.equal(tournamentMaxPlayers({ TOURNAMENT_MAX_PLAYERS: " 128 " }), 128);
  for (const bad of ["257", "1", "0", "-5", "64.5", "1e2", "sixty", ""]) {
    assert.equal(tournamentMaxPlayers({ TOURNAMENT_MAX_PLAYERS: bad }), 64, bad);
  }
});

test("adminHealthTimeoutMs: 2000 by default, 100…8000", () => {
  assert.equal(adminHealthTimeoutMs({}), 2_000);
  assert.equal(adminHealthTimeoutMs({ ADMIN_HEALTH_TIMEOUT_MS: "1500" }), 1_500);
  for (const bad of ["99", "8001", "abc", "-1"]) assert.equal(adminHealthTimeoutMs({ ADMIN_HEALTH_TIMEOUT_MS: bad }), 2_000, bad);
});
