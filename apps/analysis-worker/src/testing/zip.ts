// A minimal ZIP reader for the export tests (P10-WP5; interface check §5: "the export test reads the central directory
// itself"): the end-of-central-directory record, every central entry (name, method, sizes, local offset) and each
// entry's bytes (stored or raw deflate). Not ZIP64 (the test archives are small). Never imported by app code.
import { inflateRawSync } from "node:zlib";

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  data: Buffer;
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

export function readZip(buf: Buffer): ZipEntry[] {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65_535); i--) {
    if (buf.readUInt32LE(i) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("not a zip: no end of central directory");
  const count = buf.readUInt16LE(eocd + 10);
  let at = buf.readUInt32LE(eocd + 16);
  const out: ZipEntry[] = [];
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(at) !== CENTRAL) throw new Error(`bad central entry ${n}`);
    const method = buf.readUInt16LE(at + 10);
    const compressedSize = buf.readUInt32LE(at + 20);
    const size = buf.readUInt32LE(at + 24);
    const nameLen = buf.readUInt16LE(at + 28);
    const extraLen = buf.readUInt16LE(at + 30);
    const commentLen = buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nameLen).toString("utf8");
    if (buf.readUInt32LE(local) !== LOCAL) throw new Error(`bad local header of ${name}`);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + compressedSize);
    const data = method === 0 ? Buffer.from(raw) : method === 8 ? inflateRawSync(raw) : (() => { throw new Error(`method ${method}`); })();
    if (data.length !== size) throw new Error(`${name}: ${data.length} bytes, central directory says ${size}`);
    out.push({ name, method, compressedSize, size, data });
    at += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** Splits a multi-game PGN file into games (a tag line after movetext starts the next game). */
export function splitPgnGames(text: string): string[] {
  const games: string[] = [];
  let current: string[] = [];
  let sawMoves = false;
  for (const line of text.split("\n")) {
    if (line.startsWith("[") && sawMoves) {
      games.push(current.join("\n").trim());
      current = [];
      sawMoves = false;
    }
    if (line.trim() && !line.startsWith("[")) sawMoves = true;
    current.push(line);
  }
  if (current.join("").trim()) games.push(current.join("\n").trim());
  return games;
}
