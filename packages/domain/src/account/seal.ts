// The sealed secrets of an account deletion (phase-10 plan §6.3 AccountDeletion.emailEnc, §8.12; interface check 0.31:
// ACCOUNT_DATA_KEYS replaces the plan's LINK_TOKEN_KEYS). The web seals the member's address inside the deletion
// transaction; the worker's ACCOUNT_PURGE opens it once to send the confirmation and then nulls the column. One format,
// shared by both sides (imported by path: `@repo/domain/account/seal`).
//
//   sealed = 0x01 | len(kid) | kid (ASCII) | iv (12 bytes) | tag (16 bytes) | AES-256-GCM(ciphertext)
//
// The kid names the ACCOUNT_DATA_KEYS entry that sealed it (the first key of the ring seals; any key of the ring opens),
// so the keys rotate without re-sealing open deletions. The kid is the GCM additional data. Pure apart from node:crypto.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export interface SealKey {
  kid: string;
  /** 32 bytes. */
  key: Buffer;
}

const VERSION = 0x01;
const IV_BYTES = 12;
const TAG_BYTES = 16;

export class SealError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SealError";
  }
}

/** Seals `plain` with the ring's first key. Throws when the ring is empty (the caller stores null instead). */
export function sealText(plain: string, ring: readonly SealKey[], iv: Buffer = randomBytes(IV_BYTES)): Buffer {
  const k = ring[0];
  if (!k) throw new SealError("no sealing key");
  if (k.key.length !== 32) throw new SealError("the sealing key must be 32 bytes");
  if (iv.length !== IV_BYTES) throw new SealError("bad iv");
  const kid = Buffer.from(k.kid, "ascii");
  if (kid.length === 0 || kid.length > 16) throw new SealError("bad kid");
  const cipher = createCipheriv("aes-256-gcm", k.key, iv);
  cipher.setAAD(kid);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION, kid.length]), kid, iv, cipher.getAuthTag(), body]);
}

/** Opens a sealed value with the ring key its kid names. Throws SealError (never echoing key or plain text). */
export function openSealed(sealed: Uint8Array, ring: readonly SealKey[]): string {
  const buf = Buffer.from(sealed);
  if (buf.length < 2 + 1 + IV_BYTES + TAG_BYTES || buf[0] !== VERSION) throw new SealError("not a sealed value");
  const kidLen = buf[1]!;
  const kid = buf.subarray(2, 2 + kidLen);
  const k = ring.find((r) => r.kid === kid.toString("ascii"));
  if (!k) throw new SealError("unknown kid");
  const at = 2 + kidLen;
  const iv = buf.subarray(at, at + IV_BYTES);
  const tag = buf.subarray(at + IV_BYTES, at + IV_BYTES + TAG_BYTES);
  const body = buf.subarray(at + IV_BYTES + TAG_BYTES);
  try {
    const decipher = createDecipheriv("aes-256-gcm", k.key, iv);
    decipher.setAAD(kid);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
  } catch {
    throw new SealError("the sealed value does not open with that key");
  }
}

/** The kid a sealed value names (for logs: which key a stuck deletion needs), or null. */
export function sealedKid(sealed: Uint8Array): string | null {
  const buf = Buffer.from(sealed);
  if (buf.length < 3 || buf[0] !== VERSION) return null;
  return buf.subarray(2, 2 + buf[1]!).toString("ascii");
}
