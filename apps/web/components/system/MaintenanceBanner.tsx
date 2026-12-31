"use client";

// The maintenance banner in the shell's banner slot (phase-11 plan S20 "scheduled", §5.1 "503 routing", sys Q6, Q16,
// Q17; owner WP-F), fed by `qk.system.notice()` (the GET on mount, the socket's `system:notice`, a 503's notice):
// - `scheduled` within 24 h of its start: info "Scheduled maintenance today at 14:00 UTC (19:30 your time). Games in
//   progress will resume." Dismissible per notice id (sessionStorage);
// - `active`: warn "ReplayChess is getting an upgrade. Back around …" (or the paused areas), not dismissible; the page
//   itself swaps to /maintenance on the next document navigation;
// - `resolved` (10 min grace): good "Maintenance is over. Everything is back." Dismissible.
// Hidden on immersive routes (the game, sessions, puzzles: plan §8.6); P2's in-game restart chip covers those.
import { useEffect, useState, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { Banner } from "@/components/ui/banner";
import { isImmersivePath } from "@/lib/overlays/store";
import { dismissKey, noticeBannerKind, noticeBannerText, viewerTimeZone, type NoticeBannerKind, type SystemNoticeV1 } from "@/lib/system/notice";
import { useSystemNotice } from "@/lib/system/useSystemNotice";

const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

function readDismissed(key: string): boolean {
  try {
    return window.sessionStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function dismiss(key: string): void {
  try {
    window.sessionStorage.setItem(key, "1");
  } catch {
    // Blocked storage: hidden until the next render that rereads it.
  }
  for (const l of listeners) l();
}

const TONE: Record<NoticeBannerKind, "info" | "warn" | "good"> = { scheduled: "info", active: "warn", resolved: "good" };

/** Presentational: one notice, one kind (the dev route renders each). */
export function MaintenanceBannerView({
  notice,
  kind,
  nowMs,
  timeZone,
  onDismiss,
}: {
  notice: SystemNoticeV1;
  kind: NoticeBannerKind;
  nowMs: number;
  timeZone: string;
  onDismiss?: () => void;
}) {
  return (
    <Banner
      tone={TONE[kind]}
      live="polite"
      layout="bar"
      data-testid="shell-maintenance-banner"
      className="rc-shell-banner"
      onDismiss={kind === "active" ? undefined : onDismiss}
    >
      {noticeBannerText(kind, notice, nowMs, timeZone)}
    </Banner>
  );
}

/** The live banner (renders nothing without a notice, on immersive routes and once dismissed). */
export function MaintenanceBanner() {
  const notice = useSystemNotice();
  const pathname = usePathname() ?? "/";
  // The zone and the clock are client-only (the shell renders on the server first): read them after mount.
  const [clock, setClock] = useState<{ now: number; zone: string } | null>(null);
  useEffect(() => {
    setClock({ now: Date.now(), zone: viewerTimeZone() });
    const id = window.setInterval(() => setClock({ now: Date.now(), zone: viewerTimeZone() }), 60_000);
    return () => window.clearInterval(id);
  }, []);
  const kind = clock ? noticeBannerKind(notice, clock.now) : null;
  const key = notice && kind ? dismissKey(notice, kind) : null;
  const dismissed = useSyncExternalStore(subscribe, () => (key ? readDismissed(key) : false), () => false);

  if (!notice || !kind || !clock || isImmersivePath(pathname)) return null;
  if (dismissed && kind !== "active") return null;
  return <MaintenanceBannerView notice={notice} kind={kind} nowMs={clock.now} timeZone={clock.zone} onDismiss={() => key && dismiss(key)} />;
}
