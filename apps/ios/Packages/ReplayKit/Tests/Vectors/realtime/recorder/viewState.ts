// Stands in for client/viewState.ts while record.sh runs.
import { onView } from "./recorder";
import * as real from "./viewState.real";

export * from "./viewState.real";

export const deriveViewState: typeof real.deriveViewState = (g, serverNow) =>
  onView(g, serverNow, real.deriveViewState(g, serverNow));
