/** The owner's move and result badges. Read from the web app, so there is one copy of the art in the repository. */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { REPO } from "./paths";
import { parsePicture, type Picture } from "./svg";
import type { Tokens } from "./tokens";

export const BADGE_DIR = "apps/web/public/board_icons/svg";
export const badgeAsset = (file: string): string => `badge_${file.replaceAll("-", "_")}`;

/** The files of an end badge: one, or one for each colour of the king. */
export const endBadgeFiles = (b: { file: string; byKing: boolean }) => (b.byKing ? { white: `${b.file}_white`, black: `${b.file}_black` } : { white: b.file, black: b.file });

export function badgePictures(t: Tokens): { name: string; file: string; source: string; picture: Picture }[] {
  const files = new Set<string>();
  for (const b of Object.values(t.board.badges)) if (b.file) files.add(b.file);
  for (const b of Object.values(t.board.endBadges)) for (const f of Object.values(endBadgeFiles(b))) files.add(f);
  return [...files].sort().map((file) => {
    const at = path.join(REPO, BADGE_DIR, `${file}.svg`);
    if (!existsSync(at)) throw new Error(`tokens.json names a badge that is not in ${BADGE_DIR}: ${file}.svg`);
    const source = readFileSync(at, "utf8");
    return { name: badgeAsset(file), file, source, picture: parsePicture(source) };
  });
}
