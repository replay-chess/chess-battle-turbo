/**
 * Decrypts one backup object for a restore drill without the `age` binary (phase-13 plan §7.6 restore drill; interface
 * check N30, R11): the official age implementation from npm (`age-encryption`, the same library the worker encrypts
 * with), streaming, so a dump of any size never sits in memory.
 *
 *   pnpm tsx scripts/ops/age-decrypt.ts --identity ~/.age/replay-backups.key --in <x.dump.age> --out <x.dump>
 *                                       [--sha256 <hex>]   (the object's `sha256` metadata / audit meta: checked first)
 *
 * The identity file is an `age-keygen` file (comment lines and one `AGE-SECRET-KEY-1…` line); it must not be readable
 * by group or others (mode 600), and its content is never printed. The output is created with mode 600, never over an
 * existing file, and removed again when anything fails (a wrong key, a damaged object, a sha256 mismatch). Dumps hold
 * PII: keep `--out` on the owner's encrypted disk (plan §11.4), never inside the repository.
 *
 * Exit 0 decrypted, 1 failure (the reason printed, no key material), 2 usage.
 */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Decrypter } from "age-encryption";

export class DecryptUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DecryptUsageError";
  }
}

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** The AGE-SECRET-KEY lines of an identity file (comments and blank lines skipped). */
export function identitiesOf(text: string): string[] {
  const keys = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith("AGE-SECRET-KEY-"));
  if (keys.length === 0) throw new DecryptUsageError("the identity file holds no AGE-SECRET-KEY line");
  return keys;
}

/** Reads the identity file after checking that only its owner can read it. */
export function readIdentityFile(file: string): string[] {
  let st;
  try {
    st = statSync(file);
  } catch {
    throw new DecryptUsageError("the identity file does not exist");
  }
  if (process.platform !== "win32" && (st.mode & 0o077) !== 0) {
    throw new DecryptUsageError("the identity file is readable by group or others: chmod 600 it first");
  }
  return identitiesOf(readFileSync(file, "utf8"));
}

/** Refuses an output inside the repository (dumps hold PII). */
export function assertOutsideRepo(out: string, repoRoot = REPO_ROOT): void {
  const rel = path.relative(repoRoot, path.resolve(out));
  if (!rel.startsWith("..") && !path.isAbsolute(rel)) throw new DecryptUsageError("--out must be outside the repository (a dump holds PII)");
}

export interface DecryptResult {
  cipherBytes: number;
  plainBytes: number;
  sha256: string;
}

/** Streams `input` (age) → `out` (plain), checking the ciphertext's sha256 when `expectSha256` is given. */
export async function decryptFile(input: string, out: string, identities: readonly string[], expectSha256?: string): Promise<DecryptResult> {
  if (existsSync(out)) throw new DecryptUsageError("--out exists already: refusing to overwrite it");
  if (expectSha256 !== undefined && !/^[0-9a-f]{64}$/.test(expectSha256)) throw new DecryptUsageError("--sha256 must be 64 hex characters");
  // The whole object's hash is known only at its end, so a stated sha256 is checked in a first pass (no plaintext yet).
  const hash = createHash("sha256");
  let cipherBytes = 0;
  if (expectSha256 !== undefined) {
    for await (const chunk of createReadStream(input)) {
      hash.update(chunk as Buffer);
      cipherBytes += (chunk as Buffer).length;
    }
    const got = hash.digest("hex");
    if (got !== expectSha256) throw new Error("sha256 mismatch: the object is not the one the backup recorded");
  }
  const d = new Decrypter();
  for (const id of identities) d.addIdentity(id);
  let plainBytes = 0;
  const count = new Transform({
    transform(chunk: Buffer, _e, cb) {
      plainBytes += chunk.length;
      cb(null, chunk);
    },
  });
  try {
    const plainWeb = await d.decrypt(Readable.toWeb(createReadStream(input)) as unknown as ReadableStream<Uint8Array>);
    await pipeline(Readable.fromWeb(plainWeb as unknown as WebReadableStream<Uint8Array>), count, createWriteStream(out, { mode: 0o600, flags: "wx" }));
  } catch (error) {
    rmSync(out, { force: true });
    throw new Error(`decryption failed (${error instanceof Error ? error.message.slice(0, 120) : "unknown"})`);
  }
  if (expectSha256 === undefined) cipherBytes = statSync(input).size;
  return { cipherBytes, plainBytes, sha256: expectSha256 ?? "" };
}

export async function main(argv: readonly string[], log: (s: string) => void = console.log): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: { identity: { type: "string" }, in: { type: "string" }, out: { type: "string" }, sha256: { type: "string" } },
      strict: true,
    }));
    if (!values.identity || !values.in || !values.out) throw new DecryptUsageError("usage: --identity <file> --in <x.dump.age> --out <x.dump> [--sha256 <hex>]");
    assertOutsideRepo(values.out);
    if (!existsSync(values.in)) throw new DecryptUsageError("--in does not exist");
  } catch (e) {
    log(`age-decrypt: ${(e as Error).message}`);
    return 2;
  }
  try {
    const ids = readIdentityFile(values.identity);
    const r = await decryptFile(values.in, values.out, ids, values.sha256);
    log(`age-decrypt: ok · ${r.cipherBytes} bytes encrypted → ${r.plainBytes} bytes${values.sha256 ? " · sha256 matches" : ""}`);
    return 0;
  } catch (e) {
    log(`age-decrypt: ${(e as Error).message}`);
    return e instanceof DecryptUsageError ? 2 : 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
