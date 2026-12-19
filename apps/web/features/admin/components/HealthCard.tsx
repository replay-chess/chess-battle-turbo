"use client";
// The dashboard's Quick actions + Health card (phase-12 plan §4.10, §5.9, §8.9; board V4Admin). Health is client-only
// (it calls OCI): a Skeleton line until the first answer, then polled every 30 s while the tab is visible
// (`refetchIntervalInBackground: false`). A timeout reads "Unknown", never an error. `admin_dashboard_viewed` is sent
// once, with the first health answer.
import Link from "next/link";
import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import type { AdminHealth } from "@repo/contracts/http/admin";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tag } from "@/components/ui/tag";
import { qk } from "@/lib/api/keys";
import { adminFetch } from "../admin-api";
import { trackAdmin } from "../telemetry";

export const HEALTH_POLL_MS = 30_000;

type Tone = "good" | "warn" | "bad" | "neutral";
const SOCKET: Record<AdminHealth["socket"]["status"], { label: string; tone: Tone }> = {
  healthy: { label: "Healthy", tone: "good" },
  degraded: { label: "Degraded", tone: "warn" },
  down: { label: "Down", tone: "bad" },
  unknown: { label: "Unknown", tone: "neutral" },
};
const ANALYSIS: Record<AdminHealth["analysis"]["status"], { label: string; tone: Tone }> = {
  normal: { label: "Normal", tone: "good" },
  busy: { label: "Busy", tone: "warn" },
  backed_up: { label: "Backed Up", tone: "bad" },
  unknown: { label: "Unknown", tone: "neutral" },
};

/** "OCI · 9 games live" / "Median 8 s" (§8.9's lines; "No data" when a number is unknown). */
export function socketLine(h: AdminHealth["socket"]): string {
  return h.gamesLive === null ? "OCI" : `OCI · ${h.gamesLive} ${h.gamesLive === 1 ? "game" : "games"} live`;
}
export function analysisLine(h: AdminHealth["analysis"]): string {
  if (h.medianWaitSec !== null) return `Median ${h.medianWaitSec} s`;
  return h.queued !== null ? `${h.queued} queued` : "No data";
}

function Row({ name, line, label, tone, testId }: { name: string; line: string; label: string; tone: Tone; testId: string }) {
  return (
    <div data-testid={testId} className="grid min-h-12 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 border-b border-cb-border-subtle py-2 last:border-b-0">
      <span className="flex min-w-0 flex-col leading-[1.35]">
        <span className="font-medium">{name}</span>
        <span className="truncate text-ui text-cb-text-secondary">{line}</span>
      </span>
      <Tag tone={tone} size="md">
        {label}
      </Tag>
    </div>
  );
}

export function HealthCard({ demo }: { demo?: AdminHealth }) {
  const health = useQuery({
    queryKey: qk.admin.health(),
    queryFn: async ({ signal }) => (await adminFetch<AdminHealth>("/api/admin/health", { signal })).data,
    enabled: !demo,
    initialData: demo,
    staleTime: 15_000,
    refetchInterval: demo ? false : HEALTH_POLL_MS,
    refetchIntervalInBackground: false,
  });
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current || demo || !health.data) return;
    sent.current = true;
    trackAdmin("admin_dashboard_viewed", { health_socket: health.data.socket.status, health_analysis: health.data.analysis.status });
  }, [health.data, demo]);

  const quick = (action: "new_tournament" | "new_position" | "legends_portraits") => () => {
    if (!demo) trackAdmin("admin_quick_action_clicked", { action });
  };

  return (
    <section aria-labelledby="admin-quick" className="flex flex-col gap-2.5 self-start border border-cb-border bg-cb-surface p-4">
      <h2 id="admin-quick" className="m-0 text-overline">
        Quick actions
      </h2>
      <Link href="/admin/tournaments/new" onClick={quick("new_tournament")} className={buttonVariants({ variant: "primary", block: true })}>
        <Plus aria-hidden className="size-4" />
        Create Tournament
      </Link>
      <Link href="/admin/positions" onClick={quick("new_position")} className={buttonVariants({ variant: "secondary", block: true })}>
        Add a Position
      </Link>
      <Link href="/admin/legends" onClick={quick("legends_portraits")} className={buttonVariants({ variant: "secondary", block: true })}>
        Edit Legends
      </Link>
      <div data-testid="admin-health" aria-live="polite" aria-busy={!health.data}>
        {health.data ? (
          <>
            <Row testId="health-socket" name="Socket server" line={socketLine(health.data.socket)} {...SOCKET[health.data.socket.status]} />
            <Row testId="health-analysis" name="Analysis queue" line={analysisLine(health.data.analysis)} {...ANALYSIS[health.data.analysis.status]} />
          </>
        ) : (
          <div className="flex flex-col gap-3 py-2" aria-label="Checking the servers">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
          </div>
        )}
      </div>
    </section>
  );
}
