// The catalogue version (phase-08 plan §8.10). Server only (node:crypto).
//
// Each volume entry stores `{v: sha1(JSON(data)).slice(0, 8), data}`; the catalogue version is
// `sha1(legends.v + positions.v + a.v … e.v + lessons.v).slice(0, 8)`. It changes only when content changes, costs no
// query once the volumes are cached, and versions every client JSON URL (`?v=`), so those URLs can be immutable.
import { createHash } from "node:crypto";

export const VERSION_RE = /^[0-9a-f]{8}$/;

/** The 8-hex content hash of a volume's data (stable for equal data: JSON of the same rows in the same order). */
export function volumeHash(data: unknown): string {
  return createHash("sha1").update(JSON.stringify(data)).digest("hex").slice(0, 8);
}

export type VolumeHashes = {
  legends: string;
  positions: string;
  openings: Readonly<Record<"a" | "b" | "c" | "d" | "e", string>>;
  lessons: string;
  /**
   * Hash of what the catalogue answers hold besides the volumes: the article links (code, not rows) and the answers'
   * own shape. A deploy that changes either moves every `?v=` URL, so no immutable copy keeps the old answer.
   */
  static?: string;
};

/** `sha1(legends.v + positions.v + a..e.v + lessons.v + static).slice(0, 8)`. */
export function catalogVersionOf(h: VolumeHashes): string {
  const joined = h.legends + h.positions + h.openings.a + h.openings.b + h.openings.c + h.openings.d + h.openings.e + h.lessons + (h.static ?? "");
  return createHash("sha1").update(joined).digest("hex").slice(0, 8);
}
