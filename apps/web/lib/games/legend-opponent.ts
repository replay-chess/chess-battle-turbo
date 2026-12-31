// The opponent's name of a legend practice game in a game list (fix-r5 F8; staging 2026-12-16: Home's recent games and
// the archive labelled legend games "Engine 2200"). The engine plays the other side of a legend's position, so the row
// names that side's player: "Topalov" in "Kasparov vs Topalov" when the member had White (Kasparov). The engine's
// strength stays in the rating beside it. Position titles are "<White> vs <Black>" (p11-catalog-source positionLabel,
// games.meta.position.name); a title of any other shape names the game as it is.

/** Max length of a row's opponent name (the archive DTO allows 120, Home shows 40). */
const MAX = 120;

export function legendOpponentName(row: { mode: string | null; positionTitle: string | null; color: "w" | "b" | null; opponentName: string }): string {
  if (row.mode !== "LEGEND_BOT") return row.opponentName;
  const title = row.positionTitle?.trim();
  if (!title) return row.opponentName;
  const sides = title.split(" vs ");
  if (sides.length !== 2 || !sides[0]!.trim() || !sides[1]!.trim() || !row.color) return title.slice(0, MAX);
  return (row.color === "w" ? sides[1]! : sides[0]!).trim().slice(0, MAX);
}

/**
 * fix-r9 item 4 (staging c2ef30cd: "Your game vs Engine 2200" on Home, "Review · vs Engine 2200", the coach's "YOUR GAME
 * VS ENGINE 2200", and every bot or legend game as "Chess Bot" in a profile's game list): the ONE name of a game's
 * opponent wherever a game is listed or titled. A legend game: the legend's side (legendOpponentName); a plain bot game:
 * "Engine <strength>" (never the bot account's name); anyone else: the stored name.
 */
export function gameOpponentName(row: { mode: string | null; positionTitle: string | null; color: "w" | "b" | null; opponentName: string; botElo?: number | null }): string {
  if (row.mode === "LEGEND_BOT") return legendOpponentName(row);
  if (row.mode === "BOT" && row.botElo != null && Number.isFinite(Number(row.botElo))) return `Engine ${Number(row.botElo)}`;
  return row.opponentName;
}
