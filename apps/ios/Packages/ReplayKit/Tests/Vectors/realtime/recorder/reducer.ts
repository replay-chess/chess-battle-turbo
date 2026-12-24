// Stands in for client/reducer.ts while record.sh runs.
import { onCreate, onReduce } from "./recorder";
import * as real from "./reducer.real";

export * from "./reducer.real";

export const createClientGame: typeof real.createClientGame = (state, opts) =>
  onCreate(real.createClientGame(state, opts), state, opts ?? {});

export const reduceClient: typeof real.reduceClient = (g, a) => onReduce(g, a, real.reduceClient(g, a));
