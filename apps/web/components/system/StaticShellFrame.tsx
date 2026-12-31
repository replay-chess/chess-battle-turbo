"use client";

// The app shell drawn without Clerk, TanStack Query or a session read (phase-11 plan §4 S16 "Routes": the static root
// 404's member chrome): the same static copy of the P1 shell the offline page uses (components/system/OfflineView.tsx
// OfflineSidebar / OfflineTopBar / OfflineTabBar on ViewportStage: sidebar or rail, top bar + tab bar on phones and iPad
// portrait), plain links only (no menu), Home current. The avatar's initials and name come from the session cookie's
// display claims (`ini`, `usn`; lib/auth/auth-hint.ts) after hydration; the avatar box has a fixed size (no CLS).
import { OfflineFrame, type OfflineFrameUser } from "@/components/system/OfflineView";
import { useAuthHint } from "@/components/marketing/AuthHint";

export function StaticShellFrame({ children }: { children: React.ReactNode }) {
  const hint = useAuthHint();
  const user: OfflineFrameUser = { ref: null, initials: hint.initials, name: hint.username };
  return <OfflineFrame user={user}>{children}</OfflineFrame>;
}
