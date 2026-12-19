// scripts/ops/age-decrypt.ts (phase-13 plan §7.6 restore drill; interface check N30): the npm age library decrypts
// what the worker's pipeline encrypts (streaming, X25519 recipient), checks the object's sha256, and refuses an
// exposed identity file, an existing output and an output inside the repository; a wrong key leaves no file behind.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Encrypter, generateX25519Identity, identityToRecipient } from "age-encryption";
import { assertOutsideRepo, identitiesOf, main } from "./age-decrypt";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

async function encryptStream(plain: Buffer, recipient: string): Promise<Buffer> {
  const e = new Encrypter();
  e.addRecipient(recipient);
  const out = await e.encrypt(
    new ReadableStream<Uint8Array>({
      start(c) {
        // several chunks, as pg_dump's stdout arrives
        for (let i = 0; i < plain.length; i += 70_000) c.enqueue(new Uint8Array(plain.subarray(i, i + 70_000)));
        c.close();
      },
    }),
  );
  const parts: Uint8Array[] = [];
  const reader = out.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
  }
  return Buffer.concat(parts);
}

describe("age-decrypt", () => {
  let dir: string;
  let identityFile: string;
  let plain: Buffer;
  let cipherFile: string;
  let sha: string;

  before(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "age-decrypt-test-"));
    const identity = await generateX25519Identity();
    identityFile = path.join(dir, "replay-backups.key");
    writeFileSync(identityFile, `# created: 2026-12-16T00:00:00Z\n# public key: ${await identityToRecipient(identity)}\n${identity}\n`, { mode: 0o600 });
    plain = Buffer.concat([Buffer.from("PGDMP"), randomBytes(300_000)]);
    const cipher = await encryptStream(plain, await identityToRecipient(identity));
    cipherFile = path.join(dir, "2026-12-16.dump.age");
    writeFileSync(cipherFile, cipher);
    sha = createHash("sha256").update(cipher).digest("hex");
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  it("decrypts the stream to a 600 file and checks the sha256; the key never reaches the output", async () => {
    const out = path.join(dir, "a.dump");
    const lines: string[] = [];
    assert.equal(await main(["--identity", identityFile, "--in", cipherFile, "--out", out, "--sha256", sha], (s) => lines.push(s)), 0);
    assert.deepEqual(readFileSync(out), plain);
    assert.match(lines.join("\n"), /sha256 matches/);
    assert.ok(!lines.join("\n").includes("AGE-SECRET-KEY"));
    if (process.platform !== "win32") assert.equal((await import("node:fs")).statSync(out).mode & 0o777, 0o600);
  });

  it("a sha256 mismatch fails before any plaintext is written", async () => {
    const out = path.join(dir, "b.dump");
    assert.equal(await main(["--identity", identityFile, "--in", cipherFile, "--out", out, "--sha256", "0".repeat(64)], () => undefined), 1);
    assert.equal(existsSync(out), false);
  });

  it("a wrong identity fails and leaves no file", async () => {
    const other = path.join(dir, "other.key");
    writeFileSync(other, `${await generateX25519Identity()}\n`, { mode: 0o600 });
    const out = path.join(dir, "c.dump");
    const lines: string[] = [];
    assert.equal(await main(["--identity", other, "--in", cipherFile, "--out", out], (s) => lines.push(s)), 1);
    assert.equal(existsSync(out), false);
    assert.match(lines.join("\n"), /decryption failed/);
  });

  it("refuses: an identity readable by others, an existing output, an output inside the repo, missing options", async () => {
    const loose = path.join(dir, "loose.key");
    writeFileSync(loose, readFileSync(identityFile));
    chmodSync(loose, 0o644);
    const log: string[] = [];
    if (process.platform !== "win32") {
      assert.equal(await main(["--identity", loose, "--in", cipherFile, "--out", path.join(dir, "d.dump")], (s) => log.push(s)), 2);
      assert.match(log.join("\n"), /chmod 600/);
    }
    const existing = path.join(dir, "exists.dump");
    writeFileSync(existing, "x");
    assert.equal(await main(["--identity", identityFile, "--in", cipherFile, "--out", existing], () => undefined), 2);
    assert.equal(readFileSync(existing, "utf8"), "x");
    assert.equal(await main(["--identity", identityFile, "--in", cipherFile, "--out", path.join(REPO, "launch", "x.dump")], () => undefined), 2);
    assert.throws(() => assertOutsideRepo(path.join(REPO, "x.dump"), REPO), /outside the repository/);
    assert.doesNotThrow(() => assertOutsideRepo(path.join(tmpdir(), "x.dump"), REPO));
    assert.equal(await main(["--in", cipherFile], () => undefined), 2);
  });

  it("identity files: comments skipped, no key is an error", () => {
    assert.deepEqual(identitiesOf("# created\n\nAGE-SECRET-KEY-1ABC\n"), ["AGE-SECRET-KEY-1ABC"]);
    assert.throws(() => identitiesOf("# nothing\n"), /no AGE-SECRET-KEY/);
  });
});
