// Can a bot game be played offline in this build? (phase-11 plan §2.4 "Play vs bot offline", Q15, C-10; interface
// check §2 "P2 client-run bot runner").
//
// P2's runner plays a bot game entirely in the browser (features/game/local/useLocalGame.ts: no socket), but a game
// only starts through `POST /api/games` (useCreateBotGame: the server creates the game and its ref; the result goes
// back with `/complete`). Offline that request fails, so "Play vs bot" from the offline page or the queue's offline
// state would open the Play page and then refuse to start. Q15's default holds: the rows are not shown until a build
// can create a game on the device and sync it later (P2/P9: `POST /api/games/offline` + the outbox's `botGames` kind,
// client-data-layer §7.4). Flip this constant in that change; the rows and the `engine:ready` snapshot are in place.
export const OFFLINE_BOT_PLAYABLE = false;

/** The Play document with the bot tab (cached per member by the worker's allow-list; `ignoreSearch`). */
export const OFFLINE_BOT_HREF = "/play?tab=bot";
