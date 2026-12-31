import { HydrationBoundary } from "@tanstack/react-query";
import { AppProviders } from "@/components/providers/AppProviders";
import { AppShellView } from "@/components/shell/AppShellView";
import { ChromeProvider } from "@/components/shell/chrome-context";
import { PendingBotCompletes } from "@/features/game/local/pendingCompletes";
import { PlayUserEvents } from "@/features/play/challenge/PlayUserEvents";
import { TournamentIslands } from "@/features/tournaments/TournamentIslands";
import { serverBuildId } from "@/lib/api/context";
import { OutboxSync } from "@/lib/offline/useOutboxSync";
import { outboxPendingScript } from "@/lib/offline/outbox-pending";
import { qk } from "@/lib/api/keys";
import { getViewer } from "@/lib/auth/viewer";
import { meDataOf } from "@/lib/auth/viewer-dto";
import { ledgerAwareViewer } from "@/lib/billing/ledger-viewer";
import { getFlags } from "@/lib/flags";
import { dehydrateFor, getServerQueryClient } from "@/lib/query/server";
import { chromeModeFor, getShellSession } from "@/lib/shell/get-shell-session";
import { SystemNoticeRoot } from "@/components/system/SystemNoticeRoot";
import { ConsentSeed, ConsentSlotReserve } from "@/components/consent/ConsentAppSeed";
import { consentSeedFor } from "@/lib/consent/seed.server";
import { CONSENT_BAR } from "@/lib/p11/switches";
import { AppPwaRoots } from "../_p11/app-pwa.pwa-off";
import { PrefsBootstrap } from "@/lib/prefs/PrefsBootstrap";

// Picks the chrome once per render (SPEC D2): members get the app shell while `shell-v3` is on, everyone else
// gets the page's own marketing Navbar and Footer. Never redirects: the public catalogue pages (legends, openings,
// profile) live here too.
//
// It also seeds the viewer query, qk.me() (plan §5.3, 1B·J), so UserSync and useMe() make no GET /api/me on a hard
// load. getViewer() and getShellSession() share one cached getViewerRecord(): one DB statement per render.
//
// Signed-in viewers also mount <PendingBotCompletes /> (P2 plan 5.3.3): bot results that failed to save are re-sent
// on the next app load and on `online`. It renders nothing and reads only localStorage until a journal exists.
//
// With `play-hub-v3` on, signed-in viewers also mount <PlayUserEvents /> (phase-09 plan §5.5): the challenge accepted /
// declined toasts and the other-tab "Match found" toast. It renders nothing.
// With `tournaments-v3` on, signed-in viewers also mount <TournamentIslands /> (phase-12 plan §1.1, D12-10): the
// "{name} starts in 5 minutes" toast on any page. It loads after hydration and renders nothing.
//
// Phase 11 (plan D2, §5.1; owner WP0-SHELL): <AppProviders> holds Clerk and TanStack Query once
// NEXT_PUBLIC_PUBLIC_V3 moves them out of the root (off: children only, today's tree). The system notice banner
// (WP-F) mounts always (inert without a notice); the update and install prompts and the service-worker island (WP-E,
// WP-H) come through a variant point (app/_p11/app-pwa.pwa-{off,on}.tsx): compiled only with NEXT_PUBLIC_PWA_V3 on.
export default async function AppGroupLayout({ children }: { children: React.ReactNode }) {
  const [viewer, session] = await Promise.all([getViewer(), getShellSession()]);
  const flags = await getFlags(viewer);
  const mode = chromeModeFor(session, flags);

  const qc = getServerQueryClient();
  // trial.eligible asks the trial ledger too (FIX-2: the store mirrors this seed; lib/billing/ledger-viewer.ts).
  if (viewer) qc.setQueryData(qk.me(), meDataOf(await ledgerAwareViewer(viewer), flags, serverBuildId()));
  // Phase 11 (plan §5.2 S21, verify-2 UI M3): a member's device without the consent cookie. A stored choice is adopted
  // before the bar could mount; with none, the app shell lays out the bar's room from the first paint.
  const consent = CONSENT_BAR && viewer ? await consentSeedFor(viewer.id) : null;

  return (
    <AppProviders>
      <HydrationBoundary state={dehydrateFor(qc)}>
        <ChromeProvider mode={mode}>
          <PrefsBootstrap />
          {viewer ? <PendingBotCompletes /> : null}
          {viewer ? <OutboxSync userRef={viewer.ref} /> : null}
          {/* fix-r7: before the first paint, a graded attempt still queued on this device hides the numbers it moves
              (lib/offline/outbox-pending.ts); useOutboxSync clears the mark once the queue was answered. */}
          {viewer ? <script dangerouslySetInnerHTML={{ __html: outboxPendingScript(viewer.ref) }} /> : null}
          {viewer && flags["play-hub-v3"] ? <PlayUserEvents /> : null}
          {viewer && flags["tournaments-v3"] ? <TournamentIslands /> : null}
          <SystemNoticeRoot />
          <AppPwaRoots userRef={viewer?.ref ?? null} />
          {consent?.kind === "stored" ? <ConsentSeed stored={consent.stored} /> : null}
          {mode === "shell" && session ? (
            <AppShellView user={session.user} consentReserve={consent?.kind === "ask" ? <ConsentSlotReserve /> : undefined}>
              {children}
            </AppShellView>
          ) : (
            children
          )}
        </ChromeProvider>
      </HydrationBoundary>
    </AppProviders>
  );
}
