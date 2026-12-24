import { writeFileSync } from "node:fs";
import type { ClientAction, ClientGame, ClientResult } from "./reducer.real";
import type { ViewState } from "./viewState.real";
import type { GameState } from "../machine/types";

type Patch = Record<string, unknown>;
interface Step { action: ClientAction; state: Patch; store: Patch; out: unknown[]; views?: unknown[] }
interface Game { name: string; create: Patch; views?: unknown[]; steps: Step[] }

const games: Game[] = [];
const at = new WeakMap<ClientGame, { game: Game; step: number }>();

/** The keys that changed; a key that went away becomes null. */
function patch(before: object, after: object): Patch {
  const out: Patch = {};
  const [a, b] = [before as Patch, after as Patch];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)]))
    if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) out[k] = b[k] ?? null;
  return out;
}

const plain = (g: ClientGame): Patch => {
  const { state: _, ...rest } = g;
  return rest as unknown as Patch;
};

export function onCreate(g: ClientGame, state: GameState, opts: object): ClientGame {
  const game: Game = { name: `${process.env.RECORD_NAME} ${games.length + 1}`, create: { state, ...opts }, steps: [] };
  games.push(game);
  at.set(g, { game, step: 0 });
  return g;
}

export function onReduce(before: ClientGame, action: ClientAction, r: ClientResult): ClientResult {
  let where = at.get(before);
  if (!where) return r; // a store the test made by hand
  if (where.step !== where.game.steps.length) {
    // The test goes on from an earlier store: another game with the same beginning.
    const { views: _, ...old } = where.game;
    const game: Game = {
      ...old,
      name: `${process.env.RECORD_NAME} ${games.length + 1}`,
      steps: old.steps.slice(0, where.step).map(({ views: _v, ...s }) => s),
    };
    games.push(game);
    where = { game, step: where.step };
  }
  where.game.steps.push({
    action,
    state: patch(before.state, r.store.state),
    store: patch(plain(before), plain(r.store)),
    out: r.out,
  });
  at.set(r.store, { game: where.game, step: where.step + 1 });
  return r;
}

export function onView(g: ClientGame, serverNow: number, view: ViewState): ViewState {
  const where = at.get(g);
  if (!where) return view;
  const holder = where.step === 0 ? where.game : where.game.steps[where.step - 1]!;
  (holder.views ??= []).push({ serverNow, view: { ...view, modifiers: [...view.modifiers].sort() } });
  return view;
}

process.on("exit", () => {
  // The runner starts more than one process; only one of them plays.
  if (games.length) writeFileSync(`${process.env.RECORD_TO}/${process.env.RECORD_NAME}.json`, JSON.stringify(games));
});
