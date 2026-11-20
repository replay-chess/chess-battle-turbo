// /dev/ui/p11/maintenance (phase-11 plan S20; board V3Maintenance): every state of the maintenance page and the shell
// banner with a fixed notice and clock, for design review. `state=countdown|overrun|back|loading`, `rows=all|bank|none`,
// `view=page|banner` (`kind=scheduled|active|resolved` for the banner), `tz=<IANA zone>` (default Asia/Kolkata, so the
// "your time" half shows). The live page (/maintenance) reads the notice from GET /api/system/notice and the rows from
// the member's IndexedDB (e2e/specs/system/maintenance.spec.ts reaches it through the middleware gate). "Play vs bot"
// shows here although offline bot games are not playable in this build (lib/offline/offline-bot.ts).
import type { Metadata } from "next";
import { MaintenanceBannerView } from "@/components/system/MaintenanceBanner";
import { MaintenanceBody } from "@/components/system/MaintenanceView";
import type { OfflineRowsData } from "@/components/system/OfflineRows";
import type { MaintenancePageState, NoticeBannerKind, SystemNoticeV1 } from "@/lib/system/notice";

export const metadata: Metadata = { title: "Maintenance Demo", robots: { index: false, follow: false } };

type Params = Record<string, string | string[] | undefined>;
const pick = <T extends string>(v: string | string[] | undefined, allowed: readonly T[], fallback: T): T => {
  const s = Array.isArray(v) ? v[0] : v;
  return s && (allowed as readonly string[]).includes(s) ? (s as T) : fallback;
};

const NOTICE: SystemNoticeV1 = {
  v: 1,
  id: "2026-11-20-db-move",
  mode: "active",
  startsAt: "2026-11-20T13:00:00Z",
  endsAt: "2026-11-20T14:00:00Z",
  message: "We’re moving games to faster servers.",
  affects: ["all"],
  statusUrl: "https://status.example.com",
};

/** The board's moment: 42:00 left of a one-hour window. */
const NOW: Record<MaintenancePageState, number> = {
  countdown: Date.parse("2026-11-20T13:18:00Z"),
  overrun: Date.parse("2026-11-20T14:03:00Z"),
  back: Date.parse("2026-11-20T14:02:00Z"),
  loading: Date.parse("2026-11-20T13:18:00Z"),
};

const THUMBS = [{ fen: "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19", orient: "w" as const, label: "Loose piece, move 19" }];
const ROWS: Record<"all" | "bank" | "none", OfflineRowsData> = {
  all: { bank: { due: 6, saved: "saved this morning", thumbs: THUMBS }, bot: true, lessons: 3, review: null },
  bank: { bank: { due: 6, saved: "saved this morning", thumbs: THUMBS }, bot: false, lessons: 0, review: null },
  none: { bank: null, bot: false, lessons: 0, review: null },
};

const ZONE = /^[A-Za-z_]+(\/[A-Za-z_+-]+){0,2}$/;

export default async function MaintenanceDemoPage({ searchParams }: { searchParams: Promise<Params> }) {
  const p = await searchParams;
  const tzRaw = Array.isArray(p.tz) ? p.tz[0] : p.tz;
  const timeZone = tzRaw && ZONE.test(tzRaw) ? tzRaw : "Asia/Kolkata";
  if (pick(p.view, ["page", "banner"] as const, "page") === "banner") {
    const kind = pick<NoticeBannerKind>(p.kind, ["scheduled", "active", "resolved"], "scheduled");
    const notice: SystemNoticeV1 = { ...NOTICE, mode: kind, ...(kind === "scheduled" ? { startsAt: "2026-11-20T14:00:00Z", endsAt: "2026-11-20T14:30:00Z" } : {}) };
    const now = kind === "scheduled" ? Date.parse("2026-11-20T08:00:00Z") : kind === "active" ? NOW.countdown : NOW.back;
    return (
      <main className="flex min-h-dvh flex-col gap-4 bg-cb-bg p-6 text-cb-text">
        <MaintenanceBannerView notice={notice} kind={kind} nowMs={now} timeZone={timeZone} onDismiss={undefined} />
      </main>
    );
  }
  const state = pick<MaintenancePageState>(p.state, ["countdown", "overrun", "back", "loading"], "countdown");
  const notice = state === "loading" ? null : state === "back" ? { ...NOTICE, mode: "resolved" as const } : NOTICE;
  return (
    <MaintenanceBody
      state={state}
      notice={notice}
      nowMs={NOW[state]}
      rows={ROWS[pick(p.rows, ["all", "bank", "none"] as const, "all")]}
      timeZone={timeZone}
    />
  );
}
