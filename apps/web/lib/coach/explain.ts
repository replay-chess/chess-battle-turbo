// "Explain this move" without stored text (round 7 D1/D2): the move's own claims of the turn's catalogue, chosen by
// code, so an explanation never calls the model (instant, free, never counted). Order: the grade with the swing (else
// the grade and the evals), what the move left hanging, what the engine's reply was (the line it allowed) and its
// material, then the engine's choice instead with what it kept.
//
// Pure: the catalogue's keys only.
import type { Catalogue } from "@repo/chess-analysis/coach/claims";

/** The claim keys of an explanation of the game move at `ply`, in order (present keys only; empty: none). */
export function explainKeys(cat: Pick<Catalogue, "claims">, ply: number): string[] {
  const has = new Set(cat.claims.map((c) => c.key));
  const out: string[] = [];
  const add = (k: string) => {
    if (has.has(k) && !out.includes(k)) out.push(k);
  };
  const m = `move.${ply}`;
  if (has.has(`${m}.swing`)) add(`${m}.swing`);
  else {
    add(`${m}.grade`);
    add(`${m}.before`);
    add(`${m}.after`);
  }
  for (const c of cat.claims) if (c.key.startsWith(`${m}.hang.`)) add(c.key);
  const reply = `line.reply.${ply + 1}`;
  add(`${reply}.line`);
  // The line's material at its end (the longest material quote of the reply line).
  const mats = cat.claims.filter((c) => c.key.startsWith(`${reply}.mat.`)).map((c) => c.key);
  if (mats.length) add(mats[mats.length - 1] as string);
  if (has.has(`${m}.engine_kept`)) add(`${m}.engine_kept`);
  else add(`${m}.engine`);
  return out.slice(0, 7);
}
