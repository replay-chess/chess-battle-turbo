// Phase 13 launch-edge switch (phase-13 interface check R1; build plan rule 4). The ONLY module that reads it.
//
// `NEXT_PUBLIC_LAUNCH_EDGE=on` (deploy-scoped, inlined at build time like P11's switches; registry entry "launch-edge"
// in lib/flags/registry/p13.ts) turns on the cutover code of package P13-G:
//   - middleware: legacy API tombstones (410 `gone`), the `next.` prelaunch gate, noindex on non-canonical hosts;
//   - the service worker's legacy eviction (worker/legacy-evict.ts);
//   - the one-time legacy storage clean-up and the welcome toast (lib/storage/migrate.ts, components/launch/).
// Anything but the exact value "on" is off, and off is the site exactly as before Phase 13.
//
// The read is wrapped: in the custom service worker an unset variable is not inlined and `process` does not exist there,
// so the bare expression would throw; the wrapper turns that into "off". Next only inlines the literal
// `process.env.NEXT_PUBLIC_LAUNCH_EDGE`, so the name is spelled out here.

/** The exact value that turns the switch on. */
export const LAUNCH_EDGE_ON = "on";

/** The rule, for tests and tools that hold an env object. */
export function launchEdgeOf(env: Readonly<Record<string, string | undefined>>): boolean {
  return env.NEXT_PUBLIC_LAUNCH_EDGE === LAUNCH_EDGE_ON;
}

function readLaunchEdge(): boolean {
  try {
    return process.env.NEXT_PUBLIC_LAUNCH_EDGE === LAUNCH_EDGE_ON;
  } catch {
    return false;
  }
}

/** The launch-edge switch of this build. */
export const LAUNCH_EDGE: boolean = readLaunchEdge();
