// P6's worker environment (phase-06 plan §7.7, §7.10; interface check §5 "WK/src/env.ts (+ env.test.ts)"): the kill
// switch's per-environment default, the J4 caps, the debounce below Neon's suspend, and the WEAKNESS_SEED_FREEZE test
// hook that a production worker refuses to boot with (the TE X12 production proof registered for the `env` hook).
// No message echoes a secret.
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import { describe, it } from "node:test";
import { describeAccount, EnvError, loadEnv } from "./env";
import { defaultWeaknessSettings } from "../weakness/settings";

const k = () => randomBytes(32).toString("base64");
const RING = `wk:${k()},webwk:${k()},ws:${k()}`;
const test = {
  APP_ENV: "test",
  WORKER_DATABASE_URL: "postgresql://replay_worker:secretpw@localhost:5432/replay",
  INTERNAL_API_SECRET: RING,
  ENGINE: "fake",
};
const production = {
  APP_ENV: "production",
  WORKER_DATABASE_URL: "postgresql://replay_worker:secretpw@ep-prod-host-123.us-east-1.aws.neon.tech/neondb?sslmode=require",
  INTERNAL_API_SECRET: RING,
  WS_INTERNAL_URL: "http://socket:3002",
};
const dev = {
  APP_ENV: "dev",
  WORKER_DATABASE_URL: "postgresql://replay_worker:secretpw@ep-fancy-dust-b8b3dp81-pooler.c-14.us-east-1.aws.neon.tech/neondb?sslmode=require",
  INTERNAL_API_SECRET: RING,
  WS_INTERNAL_URL: "http://localhost:3002",
};

function refused(env: Record<string, string>, pattern: RegExp) {
  assert.throws(
    () => loadEnv(env),
    (e: unknown) => {
      assert.ok(e instanceof EnvError, String(e));
      assert.match(e.message, pattern);
      assert.doesNotMatch(e.message, /secretpw/, "never echoes the password");
      return true;
    },
  );
}

describe("P6 weakness environment", () => {
  it("defaults: on in test and dev, off in production until P13; caps 100 / 20; debounce 240 s; no seed freeze", () => {
    for (const env of [test, dev]) {
      const w = loadEnv(env).weakness;
      assert.deepEqual(w, { enabled: true, analyseCap: 100, analyseCapTrial: 20, debounceSec: 240, seedFreeze: false, healMaxRows: 40, linesBudgetMs: 20_000, inputsVersion: 1 });
    }
    assert.equal(loadEnv(production).weakness.enabled, false, "the kill switch is closed in production by default");
    assert.equal(loadEnv({ ...production, WEAKNESS_JOBS_ENABLED: "on" }).weakness.enabled, true);
    assert.equal(loadEnv({ ...dev, WEAKNESS_JOBS_ENABLED: "false" }).weakness.enabled, false);
    assert.deepEqual(defaultWeaknessSettings(), loadEnv(test).weakness);
  });

  it("WEAKNESS_HEAL_MAX_ROWS (FIX-1): rows one recompute heals, 1..300", () => {
    assert.equal(loadEnv({ ...test, WEAKNESS_HEAL_MAX_ROWS: "16" }).weakness.healMaxRows, 16);
    // FIX-3: the weakness-only engine searches' budget (1..120 s).
    assert.equal(loadEnv({ ...test, WEAKNESS_LINES_BUDGET_MS: "5000" }).weakness.linesBudgetMs, 5_000);
    assert.throws(() => loadEnv({ ...test, WEAKNESS_LINES_BUDGET_MS: "500" }), /WEAKNESS_LINES_BUDGET_MS must be within 1000\.\.120000/);
    refused({ ...test, WEAKNESS_HEAL_MAX_ROWS: "0" }, /WEAKNESS_HEAL_MAX_ROWS must be within 1\.\.300/);
    refused({ ...test, WEAKNESS_HEAL_MAX_ROWS: "many" }, /WEAKNESS_HEAL_MAX_ROWS must be an integer/);
  });

  it("WEAKNESS_SEED_FREEZE is a test hook: accepted in dev and test, refused with APP_ENV=production", () => {
    assert.equal(loadEnv({ ...test, WEAKNESS_SEED_FREEZE: "1" }).weakness.seedFreeze, true);
    assert.equal(loadEnv({ ...dev, WEAKNESS_SEED_FREEZE: "on" }).weakness.seedFreeze, true);
    refused({ ...production, WEAKNESS_SEED_FREEZE: "on" }, /WEAKNESS_SEED_FREEZE is a test hook: it is refused with APP_ENV=production/);
    assert.equal(loadEnv({ ...production, WEAKNESS_SEED_FREEZE: "off" }).weakness.seedFreeze, false);
  });

  it("WEAKNESS_DEBOUNCE_SEC stays below Neon's 5-minute suspend; the caps are bounded and ordered", () => {
    assert.equal(loadEnv({ ...test, WEAKNESS_DEBOUNCE_SEC: "0" }).weakness.debounceSec, 0);
    assert.equal(loadEnv({ ...test, WEAKNESS_DEBOUNCE_SEC: "299" }).weakness.debounceSec, 299);
    refused({ ...test, WEAKNESS_DEBOUNCE_SEC: "300" }, /WEAKNESS_DEBOUNCE_SEC must be within 0\.\.299/);
    refused({ ...test, WEAKNESS_DEBOUNCE_SEC: "4m" }, /WEAKNESS_DEBOUNCE_SEC must be an integer/);
    assert.equal(loadEnv({ ...test, WEAKNESS_ANALYSE_CAP: "150", WEAKNESS_ANALYSE_CAP_TRIAL: "30" }).weakness.analyseCap, 150);
    refused({ ...test, WEAKNESS_ANALYSE_CAP: "0" }, /WEAKNESS_ANALYSE_CAP must be within 1\.\.300/);
    refused({ ...test, WEAKNESS_ANALYSE_CAP: "40", WEAKNESS_ANALYSE_CAP_TRIAL: "50" }, /must not exceed WEAKNESS_ANALYSE_CAP/);
    refused({ ...test, WEAKNESS_JOBS_ENABLED: "maybe" }, /WEAKNESS_JOBS_ENABLED must be on or off/);
  });
});

// P10 (phase-10 plan §7.10; build plan WP0-SCHEMA): the account and notification settings. Every secret is optional at
// boot; malformed or half-set groups are refused with a message that names the variable, never its value.
describe("P10 account environment", () => {
  const b64 = (n: number) => randomBytes(n).toString("base64");
  const long = "x".repeat(40);

  it("defaults: dry-run email outside production, sending off only in test, 24 reminder runs, nothing configured", () => {
    const a = loadEnv(test).account;
    assert.deepEqual(a, {
      sending: false,
      email: { transport: "dry-run", resendApiKey: null, from: null },
      vapid: null,
      apns: null,
      fcm: null,
      reminderMaxRunsPerDay: 24,
      unsubscribeSecret: null,
      pushClickSecret: null,
      r2: null,
      posthogAdmin: null,
      accountDataKeys: [],
      webAppUrl: null,
      hashPepper: null,
    });
    assert.equal(loadEnv(dev).account.sending, true);
    assert.equal(loadEnv(dev).account.email.transport, "dry-run");
    assert.equal(loadEnv({ ...test, NOTIFY_SENDING: "on" }).account.sending, true);
  });

  it("production defaults to Resend once its key is set and needs the sender; test refuses Resend", () => {
    assert.equal(loadEnv(production).account.email.transport, "dry-run", "an image shipped before the key boots in dry-run");
    refused({ ...production, EMAIL_TRANSPORT: "resend" }, /EMAIL_TRANSPORT=resend needs RESEND_API_KEY/);
    refused({ ...production, RESEND_API_KEY: "re_secretpw" }, /needs EMAIL_FROM/);
    const ok = loadEnv({ ...production, RESEND_API_KEY: "re_secretpw", EMAIL_FROM: "ReplayChess <hello@playchess.tech>" });
    assert.equal(ok.account.email.transport, "resend");
    assert.equal(loadEnv({ ...production, EMAIL_TRANSPORT: "dry-run" }).account.email.transport, "dry-run");
    refused({ ...test, EMAIL_TRANSPORT: "resend", RESEND_API_KEY: "re_secretpw", EMAIL_FROM: "a@b.c" }, /refused with APP_ENV=test/);
    refused({ ...test, EMAIL_TRANSPORT: "smtp" }, /EMAIL_TRANSPORT must be resend or dry-run/);
    refused({ ...test, EMAIL_FROM: "not an address" }, /EMAIL_FROM must be/);
  });

  it("VAPID keys go together, with a mailto: or https: subject", () => {
    refused({ ...test, VAPID_PUBLIC_KEY: "BPub_key-1" }, /go together/);
    refused({ ...test, VAPID_PUBLIC_KEY: "BPub", VAPID_PRIVATE_KEY: "secretpw", VAPID_SUBJECT: "hello@playchess.tech" }, /VAPID_SUBJECT must be/);
    refused({ ...test, VAPID_PUBLIC_KEY: "B+P/ub", VAPID_PRIVATE_KEY: "secretpw", VAPID_SUBJECT: "mailto:hello@playchess.tech" }, /VAPID_PUBLIC_KEY must be base64url/);
    const v = loadEnv({ ...test, VAPID_PUBLIC_KEY: "BPub_key-1", VAPID_PRIVATE_KEY: "secretpw", VAPID_SUBJECT: "mailto:hello@playchess.tech" }).account.vapid;
    assert.deepEqual(v, { publicKey: "BPub_key-1", privateKey: "secretpw", subject: "mailto:hello@playchess.tech" });
  });

  it("native push (docs/native R9): each app's three names go together, the keys are checked, and none is needed", () => {
    const pem = (k: { privateKey: KeyObject }) => k.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const ec = pem(generateKeyPairSync("ec", { namedCurve: "P-256" }));
    const rsa = pem(generateKeyPairSync("rsa", { modulusLength: 2048 }));
    const none = loadEnv(test).account;
    assert.deepEqual([none.apns, none.fcm], [null, null]);

    const apns = { APNS_KEY_ID: "ABCDE12345", APNS_TEAM_ID: "TEAM000001", APNS_PRIVATE_KEY: ec };
    refused({ ...test, APNS_KEY_ID: "ABCDE12345" }, /APNS_KEY_ID, APNS_TEAM_ID and APNS_PRIVATE_KEY go together/);
    refused({ ...test, ...apns, APNS_TEAM_ID: "team" }, /APNS_TEAM_ID must be/);
    refused({ ...test, ...apns, APNS_PRIVATE_KEY: rsa }, /APNS_PRIVATE_KEY must be a PEM private key \(P-256\)/);
    refused({ ...test, ...apns, APNS_PRIVATE_KEY: "secretpw" }, /APNS_PRIVATE_KEY must be/);
    // One env line holds the key with `\\n` for its line breaks, or as base64.
    for (const v of [ec, ec.replace(/\n/g, "\\n"), Buffer.from(ec).toString("base64")]) {
      assert.deepEqual(loadEnv({ ...test, ...apns, APNS_PRIVATE_KEY: v }).account.apns?.privateKey.trim(), ec.trim());
    }

    const fcm = { FCM_PROJECT_ID: "replay-chess-dev", FCM_CLIENT_EMAIL: "push@replay-chess-dev.iam.gserviceaccount.com", FCM_PRIVATE_KEY: rsa.replace(/\n/g, "\\n") };
    refused({ ...test, FCM_PROJECT_ID: "replay-chess-dev" }, /go together/);
    refused({ ...test, ...fcm, FCM_CLIENT_EMAIL: "someone@example.com" }, /FCM_CLIENT_EMAIL must be a service account/);
    refused({ ...test, ...fcm, FCM_PRIVATE_KEY: ec }, /FCM_PRIVATE_KEY must be a PEM private key \(RSA\)/);
    const both = loadEnv({ ...test, ...apns, ...fcm }).account;
    assert.equal(both.fcm?.projectId, "replay-chess-dev");
    const said = describeAccount(both);
    assert.deepEqual([said.push, said.pushIos, said.pushAndroid], [false, true, true]);
    assert.doesNotMatch(JSON.stringify(said), /BEGIN|ABCDE12345/, "names and states only");
  });

  it("R2: three credentials together; R2_ENDPOINT overrides locally and is refused in production", () => {
    refused({ ...test, R2_ACCOUNT_ID: "acc" }, /go together/);
    const creds = { R2_ACCOUNT_ID: "acc", R2_ACCESS_KEY_ID: "id", R2_SECRET_ACCESS_KEY: "secretpw", R2_BUCKET: "media", R2_PRIVATE_BUCKET: "private" };
    assert.deepEqual(loadEnv({ ...test, ...creds }).account.r2, {
      accountId: "acc",
      accessKeyId: "id",
      secretAccessKey: "secretpw",
      bucket: "media",
      privateBucket: "private",
      endpoint: "https://acc.r2.cloudflarestorage.com",
    });
    assert.equal(loadEnv({ ...test, ...creds, R2_ENDPOINT: "http://127.0.0.1:5024/" }).account.r2?.endpoint, "http://127.0.0.1:5024");
    refused({ ...production, EMAIL_TRANSPORT: "dry-run", ...creds, R2_ENDPOINT: "http://127.0.0.1:5024" }, /refused with APP_ENV=production/);
  });

  it("secrets are at least 32 characters; PostHog admin keys go together; WEB_APP_URL is https in production", () => {
    refused({ ...test, UNSUBSCRIBE_SECRET: "secretpw" }, /UNSUBSCRIBE_SECRET must be at least 32/);
    refused({ ...test, PUSH_CLICK_SECRET: "secretpw" }, /PUSH_CLICK_SECRET must be at least 32/);
    refused({ ...test, HASH_PEPPER: "secretpw" }, /HASH_PEPPER must be at least 32/);
    const a = loadEnv({ ...test, UNSUBSCRIBE_SECRET: long, PUSH_CLICK_SECRET: long, HASH_PEPPER: long }).account;
    assert.equal(a.unsubscribeSecret, long);
    refused({ ...test, POSTHOG_PERSONAL_API_KEY: "phx_secretpw" }, /go together/);
    refused({ ...test, POSTHOG_PERSONAL_API_KEY: "phx_secretpw", POSTHOG_PROJECT_ID: "abc" }, /must be a number/);
    assert.deepEqual(loadEnv({ ...test, POSTHOG_PERSONAL_API_KEY: "phx_k", POSTHOG_PROJECT_ID: "12345" }).account.posthogAdmin, {
      personalApiKey: "phx_k",
      projectId: "12345",
    });
    refused({ ...production, EMAIL_TRANSPORT: "dry-run", WEB_APP_URL: "http://playchess.tech" }, /WEB_APP_URL must be https/);
    assert.equal(loadEnv({ ...test, WEB_APP_URL: "http://localhost:4000/" }).account.webAppUrl, "http://localhost:4000");
    refused({ ...test, REMINDER_MAX_RUNS_PER_DAY: "0" }, /REMINDER_MAX_RUNS_PER_DAY must be within 1\.\.1440/);
    assert.equal(loadEnv({ ...test, REMINDER_MAX_RUNS_PER_DAY: "48" }).account.reminderMaxRunsPerDay, 48);
  });

  it("ACCOUNT_DATA_KEYS: kid:base64 32-byte keys, first one seals; never echoes a key", () => {
    const k1 = b64(32);
    const k2 = b64(32);
    const ring = loadEnv({ ...test, ACCOUNT_DATA_KEYS: `a1:${k1}, a0:${k2}` }).account.accountDataKeys;
    assert.deepEqual(ring.map((k) => k.kid), ["a1", "a0"]);
    assert.equal(ring[0]!.key.toString("base64"), k1);
    const short = b64(16);
    assert.throws(
      () => loadEnv({ ...test, ACCOUNT_DATA_KEYS: `a1:${short}` }),
      (e: unknown) => e instanceof EnvError && /32 bytes/.test(e.message) && !e.message.includes(short),
    );
    refused({ ...test, ACCOUNT_DATA_KEYS: `A!:${k1}` }, /kid must be/);
    refused({ ...test, ACCOUNT_DATA_KEYS: `a1:${k1},a1:${k2}` }, /duplicate kid/);
    refused({ ...test, ACCOUNT_DATA_KEYS: "a1:not base64!" }, /not base64/);
  });
});

describe("FIX-C D: COACH_TEXT_EFFORT", () => {
  it("with REVIEW_LLM_TEXT on, a bad COACH_TEXT_EFFORT refuses the boot; a good one reaches the LLM settings (default low)", () => {
    const on = { ...test, REVIEW_LLM_TEXT: "on", COACH_LLM_PROVIDER: "openrouter", OPENROUTER_API_KEY: "sk-or-placeholder", COACH_TEXT_MODEL: "test/model-a" };
    assert.throws(() => loadEnv({ ...on, COACH_TEXT_EFFORT: "fast" }), (e: unknown) => e instanceof EnvError && /COACH_TEXT_EFFORT must be one of/.test(e.message));
    const llm = loadEnv({ ...on, COACH_TEXT_EFFORT: "minimal" }).coach.llm;
    assert.equal(llm?.provider === "openrouter" && llm.settings.effort, "minimal");
    const def = loadEnv(on).coach.llm;
    assert.equal(def?.provider === "openrouter" && def.settings.effort, "low");
  });
});
