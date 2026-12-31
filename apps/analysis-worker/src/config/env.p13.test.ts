// P13 backup settings (phase-13 plan §7.6, §8.6; config/env.ts parseBackupSettings): switches off by default, the boot
// guards, and no value in what boot logs.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, it } from "node:test";
import { backupConfigured, commandArgv, describeBackup, EnvError, loadEnv, parseBackupSettings } from "./env";

const RECIPIENT = "age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p";
const R2 = {
  R2_BACKUP_BUCKET: "replay-backups-dev",
  R2_BACKUP_ACCESS_KEY_ID: "AKTEST",
  R2_BACKUP_SECRET_ACCESS_KEY: "s3cr3t-value-not-logged",
  R2_BACKUP_ENDPOINT: "http://127.0.0.1:6924",
};
const LOCAL_DB = "postgresql://replay_backup:pw@127.0.0.1:56900/replay";
const FULL = { ...R2, BACKUP_DATABASE_URL: LOCAL_DB, BACKUP_AGE_RECIPIENT: RECIPIENT };

describe("parseBackupSettings", () => {
  it("defaults: off, neon/dev outside production, pg_dump / pg_restore, not configured", () => {
    const s = parseBackupSettings({}, "dev");
    assert.equal(s.enabled, false);
    assert.equal(s.prefix, "neon/dev");
    assert.deepEqual(s.pgDumpCmd, ["pg_dump"]);
    assert.deepEqual(s.pgRestoreCmd, ["pg_restore"]);
    assert.equal(backupConfigured(s), false);
    assert.equal(parseBackupSettings({}, "production").prefix, "neon/production");
  });

  it("a complete set is configured; the R2 settings take the worker client's shape", () => {
    const s = parseBackupSettings(FULL, "local");
    assert.equal(backupConfigured(s), true);
    assert.deepEqual(s.r2, { accountId: "backup", accessKeyId: "AKTEST", secretAccessKey: R2.R2_BACKUP_SECRET_ACCESS_KEY, bucket: "replay-backups-dev", privateBucket: null, endpoint: "http://127.0.0.1:6924" });
    assert.equal(parseBackupSettings({ ...FULL, BACKUP_ENABLED: "true" }, "test").enabled, true);
  });

  it("the docker exec wrapper is argv, shell syntax is refused", () => {
    const cmd = "docker exec -i -e PGUSER -e PGPASSWORD -e PGDATABASE -e PGHOST=127.0.0.1 -e PGPORT=5432 rc-p13-dev-pg pg_dump";
    assert.deepEqual(parseBackupSettings({ BACKUP_PG_DUMP_CMD: cmd }, "dev").pgDumpCmd, cmd.split(" "));
    assert.throws(() => commandArgv("pg_dump; rm -rf /", "pg_dump", "BACKUP_PG_DUMP_CMD"), /no shell syntax/);
    assert.throws(() => commandArgv("pg_dump $(id)", "pg_dump", "BACKUP_PG_DUMP_CMD"), /no shell syntax/);
  });

  const refused: [string, Record<string, string>, "dev" | "production" | "test" | "local", RegExp][] = [
    ["enabled without the set", { BACKUP_ENABLED: "true" }, "production", /BACKUP_ENABLED needs/],
    ["only some R2 names", { R2_BACKUP_BUCKET: "replay-backups" }, "dev", /go together/],
    ["the production prefix outside production", { BACKUP_PREFIX: "neon/production" }, "dev", /refused with APP_ENV=dev/],
    ["another prefix in production", { BACKUP_PREFIX: "neon/dev" }, "production", /must be neon\/production/],
    ["a bad prefix", { BACKUP_PREFIX: "../x" }, "dev", /path segments/],
    ["the owner role", { BACKUP_DATABASE_URL: "postgresql://neondb_owner:pw@127.0.0.1:5432/db" }, "dev", /owner role/],
    ["a pooler host", { BACKUP_DATABASE_URL: "postgresql://replay_backup@ep-x-pooler.us-east-1.aws.neon.tech/db" }, "production", /direct endpoint/],
    ["a non-dev remote host on dev", { BACKUP_DATABASE_URL: "postgresql://replay_backup@db.example.com/db" }, "dev", /not a local Postgres/],
    ["a remote host in test", { BACKUP_DATABASE_URL: "postgresql://replay_backup@db.example.com/db" }, "test", /not local/],
    ["a host parameter", { BACKUP_DATABASE_URL: "postgresql://replay_backup:pw@127.0.0.1/db?host=evil" }, "dev", /override the host/],
    ["a non-age recipient", { BACKUP_AGE_RECIPIENT: "ssh-ed25519 AAAA" }, "dev", /age public key/],
    ["a fake endpoint in production", { ...R2, BACKUP_PREFIX: "neon/production" }, "production", /r2\.cloudflarestorage\.com/],
    ["a remote non-R2 endpoint", { ...R2, R2_BACKUP_ENDPOINT: "https://s3.example.com" }, "dev", /R2 or a local S3 fake/],
  ];
  for (const [name, raw, appEnv, re] of refused) {
    it(`refuses ${name}`, () => {
      assert.throws(
        () => parseBackupSettings(raw, appEnv),
        (e: unknown) => e instanceof EnvError && re.test(e.message) && !e.message.includes("pw@") && !e.message.includes("s3cr3t"),
      );
    });
  }

  it("production accepts the R2 endpoint and the production prefix", () => {
    const s = parseBackupSettings(
      { ...FULL, BACKUP_ENABLED: "true", R2_BACKUP_ENDPOINT: "https://abc123.r2.cloudflarestorage.com", R2_BACKUP_BUCKET: "replay-backups", BACKUP_DATABASE_URL: "postgresql://replay_backup@ep-calm-1.us-east-1.aws.neon.tech/neondb?sslmode=require" },
      "production",
    );
    assert.equal(s.enabled, true);
    assert.equal(s.prefix, "neon/production");
  });

  it("describeBackup prints names and states, never a value", () => {
    const text = JSON.stringify(describeBackup(parseBackupSettings(FULL, "local")));
    assert.match(text, /"configured":true/);
    for (const secret of [R2.R2_BACKUP_SECRET_ACCESS_KEY, "AKTEST", "pw@", RECIPIENT]) assert.ok(!text.includes(secret), secret);
  });

  it("loadEnv carries the backup settings (off by default)", () => {
    const env = loadEnv({
      APP_ENV: "test",
      WORKER_DATABASE_URL: "postgresql://replay_worker:pw@127.0.0.1:5432/replay",
      ENGINE: "fake",
      INTERNAL_API_SECRET: `wk:${randomBytes(32).toString("base64url")},webwk:${randomBytes(32).toString("base64url")}`,
    });
    assert.equal(env.backup.enabled, false);
    assert.equal(env.backup.prefix, "neon/dev");
  });
});
