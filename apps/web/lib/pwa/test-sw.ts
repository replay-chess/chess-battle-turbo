// The `test-sw` hook's guard (lib/test-hooks/registry.ts; lib/pwa/useUpdate.ts installs window.__rcTestSw, the fake
// waiting worker the update-prompt specs drive). Only a test build (NEXT_PUBLIC_APP_ENV=test) that also records the
// telemetry sink: never in a production build, whatever else is set. Its own module so the guard is unit-tested where it
// can fail (verify-2 security N4: the old browser proof on `/` could never see the hook, which loads with (app) pages).
import { isTestBuild } from "@/lib/env";

export function testSwHookAllowed(
  appEnv: string | undefined = process.env.NEXT_PUBLIC_APP_ENV,
  telemetrySink: string | undefined = process.env.NEXT_PUBLIC_TELEMETRY_SINK,
): boolean {
  return isTestBuild(appEnv) && telemetrySink === "1";
}
