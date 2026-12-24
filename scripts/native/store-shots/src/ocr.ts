// The text of a picture, read by the Mac's own recogniser (ocr.swift, compiled once and kept outside the repository).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { HOME, HERE } from "./env";

export interface Line { text: string; conf: number; x: number; y: number; w: number; h: number }

const ENV = { ...process.env, DEVELOPER_DIR: process.env.DEVELOPER_DIR ?? "/Applications/Xcode.app/Contents/Developer" };

function tool(): string {
  const src = path.join(HERE, "src/ocr.swift");
  const bin = path.join(HOME, ".cache", `ocr-${createHash("sha256").update(readFileSync(src)).digest("hex").slice(0, 12)}`);
  if (!existsSync(bin)) {
    mkdirSync(path.dirname(bin), { recursive: true });
    execFileSync("xcrun", ["swiftc", "-O", src, "-o", bin], { env: ENV, stdio: ["ignore", "ignore", "inherit"] });
  }
  return bin;
}

/** One list of lines per file, top to bottom. */
export function read(files: string[]): Line[][] {
  if (!files.length) return [];
  const out = execFileSync(tool(), files, { env: ENV, maxBuffer: 64 * 1024 * 1024 }).toString();
  return out.trim().split("\n").map((l) => (JSON.parse(l) as { lines: Line[] }).lines.sort((a, b) => a.y - b.y || a.x - b.x));
}
