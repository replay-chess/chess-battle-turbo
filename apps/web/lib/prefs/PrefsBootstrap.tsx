// <PrefsBootstrap/> (phase-10 plan §5.2 "Store seeding", §13 WP2.3; interface check §0.25): rendered once by the
// (app) layout. For a signed-in member with `account-v3` on it emits
//
//   1. the inline pre-paint script (./bootstrap.ts): the server's document only when the `rc_pv` cookie says this
//      browser holds another version (≤ 4 KB), else ~60 bytes; it sets the board/theme attributes on <html> before the
//      first frame, so a reload never flashes the default board or theme;
//   2. <PrefsRoot> (the app-wide store and its sync, ./PrefsRoot.tsx), seeded with the same document;
//   3. <AccountIslands/>: <AccountUserEvents/> (the passive milestone toast listener) and <NotifPromptHost/> (the
//      pre-permission prompt for the automatic entry points), both FIX-1 (verify-1 M4, M6), loaded after hydration.
//
// One `user_settings` primary-key read per render (React-cached: Settings and the hub share it). With the flag off,
// or signed out, it renders nothing and reads nothing, so the app behaves exactly as before Phase 10.
import "server-only";
import { Suspense } from "react";
import { cookies } from "next/headers";
import { PREFS_VERSION_COOKIE } from "@repo/contracts/http/preferences.plain";
import { getViewer } from "@/lib/auth/viewer";
import { getPrefs } from "@/lib/data/prefs";
import { getFlags } from "@/lib/flags";
import { logger } from "@/lib/logger";
import { bootstrapScript, needsInlineDoc } from "./bootstrap";
import { p10WebEnv } from "@/lib/p10/env.server";
import { AccountIslands } from "./AccountIslands";
import { PrefsRoot } from "./PrefsRoot";
import { sectionsSeedOf } from "./seed";

export async function PrefsBootstrap() {
  const viewer = await getViewer();
  if (!viewer) return null;
  const flags = await getFlags(viewer);
  if (!flags["account-v3"]) return null;
  let data;
  try {
    data = await getPrefs(viewer);
  } catch (err) {
    // No document: the tab still gets the store (defaults, then localStorage) and a later fetch catches up.
    logger.error(`prefs bootstrap: read failed (${err instanceof Error ? err.name : "unknown"})`);
    data = null;
  }
  const version = data?.version ?? 0;
  const cookie = (await cookies()).get(PREFS_VERSION_COOKIE)?.value;
  const sections = sectionsSeedOf(data);
  const inline =
    data && needsInlineDoc(cookie ? decodeURIComponent(cookie) : null, viewer.ref, version)
      ? { version, updatedAt: data.updatedAt, sections, play: data.prefs.play }
      : null;
  const seed = {
    play: data?.prefs.play ?? {},
    version,
    updatedAt: data?.updatedAt ?? null,
    sections,
  };
  return (
    <>
      <script
        id="rc-prefs-bootstrap"
        dangerouslySetInnerHTML={{
          __html: bootstrapScript(viewer.ref, inline),
        }}
      />
      <PrefsRoot userRef={viewer.ref} seed={seed} />
      <Suspense fallback={null}>
        <AccountIslands vapidPublicKey={vapidKey()} timeZone={viewer.user.timeZone ?? "UTC"} />
      </Suspense>
    </>
  );
}

/** NEXT_PUBLIC_VAPID_PUBLIC_KEY (null: push is not configured here; the prompt then says so). */
function vapidKey(): string | null {
  try {
    return p10WebEnv().vapidPublicKey;
  } catch {
    return null;
  }
}
