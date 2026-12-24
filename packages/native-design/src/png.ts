import { readFileSync } from "node:fs";

/** Size of a PNG and whether it can be transparent, from its first chunks. */
export function readPng(file: string): { width: number; height: number; alpha: boolean } {
  const b = readFileSync(file);
  if (b.toString("latin1", 1, 4) !== "PNG" || b.toString("latin1", 12, 16) !== "IHDR") throw new Error(`${file} is not a PNG`);
  const type = b[25]!;
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20), alpha: type === 4 || type === 6 || b.includes("tRNS", 26, "latin1") };
}
