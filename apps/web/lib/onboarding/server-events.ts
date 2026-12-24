// Server-side onboarding events (phase-04 plan §7.2: `onb_completed_server` after PATCH {complete}). Sent with
// posthog-node inside `after()`, so telemetry never delays or fails the response; `distinct_id` is the viewer's
// public ref. Skipped when no PostHog key is configured (CI's sink points POSTHOG_HOST at the local collector).
// Server code only (posthog-node); no `server-only` marker, so the route contract tests can load the ME-4 route.
import type { OnboardingServerEventName, OnboardingServerProps } from "@repo/analytics/events/onboarding";
import { serverAppEnv, serverCapturer } from "@/lib/analytics/server-capture";

/** Sends one onboarding server event (`@repo/analytics` events/onboarding.ts). Call it inside `after()`. Never throws. */
export async function captureOnboardingServerEvent<N extends OnboardingServerEventName>(
  event: N,
  props: OnboardingServerProps<N>,
  distinctId: string,
): Promise<void> {
  try {
    const client = await serverCapturer();
    if (!client) return;
    client.capture({ distinctId, event, properties: { ...props, app_env: serverAppEnv() } });
    await client.flush();
  } catch {
    // Telemetry must never fail an onboarding request.
  }
}
