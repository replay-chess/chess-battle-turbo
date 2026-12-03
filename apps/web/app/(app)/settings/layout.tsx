// The Settings shell (phase-10 plan §4.5, §5.2 "Settings shell", §5.7). With `account-v3` off this layout renders its
// children untouched (P4's /settings/connected stays exactly as before; every other /settings page 404s). On: the
// list + detail shell around the section page, the server's preferences as the controls' first paint, a socket token
// minted here (RealtimeBoot) so `prefs:updated` from another device arrives on any section, and noindex metadata.
// First paint: the viewer row (already read) + one `user_settings` PK read shared with <PrefsBootstrap>; the Training
// row summary adds one `training_profiles` PK read for members with P5's `train` flag.
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { auth } from "@clerk/nextjs/server";
import { serverBuildId } from "@/lib/api/context";
import { getViewer, type Viewer } from "@/lib/auth/viewer";
import { getSettingsShellData, getTrainingSettings } from "@/lib/data/settings";
import { getFlags } from "@/lib/flags";
import { logger } from "@/lib/logger";
import { PrefsRealtime } from "@/lib/prefs/PrefsRealtime";
import { RealtimeBoot } from "@/lib/realtime/RealtimeBoot";
import type { SocketToken } from "@/lib/realtime/connection";
import { createMetadata } from "@/lib/seo";
import { entFromSessionClaims, mintSocketTokenForViewer, SocketTokenConfigError } from "@/lib/socket-token";
import { SettingsProviders } from "@/features/settings/SettingsProviders";
import { SettingsShell } from "@/features/settings/SettingsShell";
import { trainingSummary } from "@/features/settings/summaries";

export const metadata: Metadata = createMetadata({
  title: "Settings",
  description: "Board, pieces, sounds, training, appearance, notifications, account and membership.",
  path: "/settings",
  noIndex: true,
});

async function mintToken(viewer: Viewer): Promise<SocketToken | null> {
  try {
    const nowMs = Date.now();
    const { sessionClaims } = await auth();
    const ent = entFromSessionClaims((sessionClaims as { md?: unknown } | null)?.md, nowMs);
    const { token, expiresAt } = mintSocketTokenForViewer(viewer, { nowMs, ent });
    return { token, expiresAt };
  } catch (err) {
    if (!(err instanceof SocketTokenConfigError)) throw err;
    logger.error(`settings layout: cannot mint a socket token (${err.message}); the client will fetch one`);
    return null;
  }
}

export default async function SettingsLayout({ children }: { children: React.ReactNode }) {
  const viewer = await getViewer();
  const flags = await getFlags(viewer);
  if (!flags["account-v3"]) return children;
  if (!viewer) redirect("/sign-in?redirect_url=%2Fsettings");
  const member = viewer.entitlement.member;
  const trainingOn = member && !!flags.train;
  const [data, token, training] = await Promise.all([
    getSettingsShellData(viewer),
    mintToken(viewer),
    trainingOn ? getTrainingSettings(viewer) : Promise.resolve(null),
  ]);
  return (
    <>
      <RealtimeBoot token={token} buildId={serverBuildId()} />
      <PrefsRealtime hold />
      <SettingsProviders sections={data.sections}>
        <SettingsShell
          member={member}
          trainingOn={trainingOn}
          summaries={{
            account: data.emailMasked,
            connected: data.connected,
            membership: data.membership,
            training: training ? trainingSummary(training) : null,
          }}
          profileHref={data.profileHref}
          displayName={data.displayName}
          avatarUrl={data.avatarUrl}
        >
          {children}
        </SettingsShell>
      </SettingsProviders>
    </>
  );
}
