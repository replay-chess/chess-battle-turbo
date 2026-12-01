// The (app) group's 404 with NEXT_PUBLIC_PUBLIC_V3 OFF (phase-11 plan §4 S16; interface check R0.1). Owner WP-D.
// Today's root 404 body ("Off the Board"), now inside the group's layout.
// Variant point: a build with NEXT_PUBLIC_PUBLIC_V3=on compiles ./app-not-found.p11-on.tsx instead.
import { NotFoundPage } from "./not-found.p11-off";

export function AppNotFound() {
  return <NotFoundPage />;
}
