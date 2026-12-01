// 32-bit FNV-1a (the same function as `bot/strength.ts` `hashString`, kept here so the matchmaking modules, which the
// browser imports for the hub preview, do not pull in the bot ladder and chess.js).

export function fnv1a32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
