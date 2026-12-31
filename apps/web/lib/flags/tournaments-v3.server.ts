// `tournaments-v3` for the v3 tournament APIs (phase-12 plan §7.10; verify-1 security finding 3). The flag gates
// availability, never authorisation (every route still checks the session, membership, host and the DB role):
//
//   tournamentsV3Gate(viewer)   route()'s per-viewer `gate` on the session routes (join, leave, my state, my results,
//                               my tournaments, start, end): the viewer's flag (P1 getFlags, per-request cache);
//                               off → 404, so a flags-off member cannot join, leave, start or end an arena.
//   tournamentsV3EnvGate(env)   route()'s `envGate` on every v3 tournament route, the public reads included: the flag
//                               as the deployment's environment sets it (FLAGS_OVERRIDE where honoured, the flags-off
//                               project). The public reads are no-Clerk and CDN-cached (route-classes/p12.ts), so they
//                               cannot ask the viewer's flag; on a deployed site they answer, and what they show is
//                               public data of public arenas only (invite-only and legacy rows are never listed).
//
// A test seam replaces the per-viewer reader (as require-admin-page.ts setAdminV3Flag).
import "server-only";
import type { Viewer } from "@/lib/auth/viewer";
import { tournamentsV3AtEdge } from "@/lib/auth/route-classes/p12";
import { getFlags } from "@/lib/flags";

type Env = Readonly<Record<string, string | undefined>>;
type TournamentsV3Flag = (viewer: Viewer | null) => Promise<boolean>;

const defaultFlag: TournamentsV3Flag = async (viewer) => (await getFlags(viewer))["tournaments-v3"] === true;
let flag: TournamentsV3Flag = defaultFlag;

/** `tournaments-v3` for this viewer (null: signed out). */
export function tournamentsV3ForViewer(viewer: Viewer | null): Promise<boolean> {
  return flag(viewer);
}

/** Test seam: replaces the flag reader; returns the restore function. */
export function setTournamentsV3Flag(next: TournamentsV3Flag): () => void {
  const previous = flag;
  flag = next;
  return () => {
    flag = previous;
  };
}

/** route()'s `gate` for the v3 tournament session routes: false → 404 (after the 401 check). */
export const tournamentsV3Gate = (viewer: Viewer): Promise<boolean> => flag(viewer);

/** route()'s `envGate` for every v3 tournament route: false → 404 for every caller. */
export const tournamentsV3EnvGate = (env: Env): boolean => tournamentsV3AtEdge(env);
