// Famous games (historical scores, public domain). The five legend games come from the database seed's own file; the
// others are for the screenshots, tournaments and lessons.
import {
  ANDERSSEN_KIESERITZKY_PGN,
  BYRNE_FISCHER_PGN,
  KASPAROV_TOPALOV_PGN,
  OPERA_GAME_PGN,
  TOPALOV_SHIROV_PGN,
} from "../../db/prisma/fixtures/design-legend-positions";

export const LEGEND_PGN: Readonly<Record<string, string>> = {
  "opera-game": OPERA_GAME_PGN,
  "byrne-fischer-1956": BYRNE_FISCHER_PGN,
  "topalov-shirov-1998": TOPALOV_SHIROV_PGN,
  "kasparov-topalov-1999": KASPAROV_TOPALOV_PGN,
  "anderssen-kieseritzky-1851": ANDERSSEN_KIESERITZKY_PGN,
};
