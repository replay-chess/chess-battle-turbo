// The legacy tournament helpers (`POST /api/tournament/create`, the E2E cleanup `DELETE /api/tournament/{ref}`), kept
// for the legacy lifecycle spec `e2e/specs/tournament.spec.ts`, which runs in the flags-off project (`tournaments-v3`
// off: the legacy pages and routes are the dev site until the deletion PR; build-plan rule 3, interface check D-A).
// Both files go with the legacy tournament code in the deletion PR. The temporary-Clerk-user helpers are not restored
// (stage A never creates Clerk users; the spec signs in the shared members J, K, L, M).
import type { Page } from "@playwright/test";
import { WEB_PORT } from "./socket-server";

/**
 * Create a tournament via the authenticated API from a signed-in page context.
 * Returns the `tournamentReferenceId`.
 */
export async function createTournamentViaApi(
  page: Page,
  name: string,
): Promise<string> {
  const result = await page.evaluate(async (tournamentName: string) => {
    const res = await fetch("/api/tournament/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: tournamentName,
        description: "E2E test tournament",
        mode: "FREE",
        durationMinutes: 30,
        initialTimeSeconds: 300,
        incrementSeconds: 5,
        scheduledStartAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      }),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Failed to create tournament: ${res.status} ${text}`);
    }
    const data = await res.json();
    return data.data.referenceId as string;
  }, name);

  return result;
}

/**
 * Delete a tournament and all its associated games/transactions via the
 * cleanup API. Authenticated with E2E_CLEANUP_SECRET (no browser context needed).
 */
export async function deleteTournamentViaApi(
  tournamentRefId: string,
  /** The project's base URL (the flags-off project has its own server); else the run's main web server. */
  projectBaseUrl?: string,
): Promise<void> {
  const secret = process.env.E2E_CLEANUP_SECRET;
  if (!secret) {
    throw new Error("E2E_CLEANUP_SECRET is required for tournament cleanup");
  }

  // The run's own web server (E2E_PORT_OFFSET moves it) or the deployed site.
  const baseUrl = projectBaseUrl || process.env.PLAYWRIGHT_TEST_BASE_URL || process.env.E2E_BASE_URL || `http://localhost:${WEB_PORT}`;
  const res = await fetch(`${baseUrl}/api/tournament/${tournamentRefId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${secret}` },
    signal: AbortSignal.timeout(30_000),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Failed to delete tournament: ${res.status} ${text}`);
  }
}
