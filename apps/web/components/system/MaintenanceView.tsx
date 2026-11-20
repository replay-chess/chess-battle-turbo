"use client";

// The /maintenance page (phase-11 plan S20 `page`, §5.2, §8.12; board V3Maintenance; owner WP-F). A static document in
// the `(system)` group: no Clerk, no TanStack Query, no session. Middleware rewrites gated `(app)`, onboarding and
// checkout documents to it during an `active` notice covering `all` (URL unchanged, 503).
//
// - The notice is read once on mount with a direct fetch (lib/system/fetch-notice.ts); after the countdown reaches 0
//   it is read every 15 s, only while the tab is visible (CDN-cached, s-maxage 30).
// - `countdown`: mono `mm:ss` (`role="timer"`, `aria-live="off"`; a polite line every 5 minutes), the elapsed bar and
//   "Back around 14:00 UTC (19:30 your time)"; `overrun` (past `endsAt`, still active): "Taking longer than planned";
//   `back` (resolved or no notice): "We’re Back" + Reload (automatic only while the tab is hidden).
// - "Still works on this device": the member's IndexedDB snapshots, the same rules as /offline (a row with no data is
//   not rendered; Play vs bot only when an offline bot game can run).
// Layout: one viewport (the document never scrolls; the main area scrolls inside on a short screen); two columns from
// 1100 px, one below.
import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { ArrowUpRight, BookOpen, Bot, Crosshair, RotateCcw, Wrench } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { ProgressBar } from "@/components/ui/progress";
import { track } from "@/lib/analytics/track";
import { readOfflineSummary, savedLabel, type OfflineSummary } from "@/lib/offline/idb";
import { OFFLINE_BOT_PLAYABLE } from "@/lib/offline/offline-bot";
import { fetchNotice } from "@/lib/system/fetch-notice";
import {
  COUNTDOWN_ANNOUNCE_MS,
  MAINTENANCE_COPY,
  NOTICE_POLL_MS,
  backAroundLine,
  footnoteLine,
  formatLeft,
  maintenancePageState,
  msLeft,
  viewerTimeZone,
  windowProgress,
  type MaintenancePageState,
  type SystemNoticeV1,
} from "@/lib/system/notice";
import { cn } from "@/lib/utils";
import { OfflineLinkRow, type OfflineRowsData } from "./OfflineRows";

export type MaintenanceRowKind = "bank" | "lessons" | "bot";

/** The status page link: the notice's own, else NEXT_PUBLIC_STATUS_URL (hidden while neither is set, Q3). */
export function statusUrlOf(notice: SystemNoticeV1 | null): string | null {
  const url = notice?.statusUrl ?? process.env.NEXT_PUBLIC_STATUS_URL ?? "";
  return /^https?:\/\//.test(url) ? url : null;
}

/** The rows from the stored snapshots (the /offline rules: a row with no data is not rendered). */
export function maintenanceRowsFrom(s: OfflineSummary, now: number): OfflineRowsData {
  return {
    bank: s.bank ? { due: s.bank.due, saved: savedLabel(s.bank.savedAt, now), thumbs: s.bank.thumbs } : null,
    bot: OFFLINE_BOT_PLAYABLE && s.engine !== null,
    lessons: 0,
    review: null,
  };
}

/** True when the right column has at least one row. */
export function hasMaintenanceRows(rows: OfflineRowsData): boolean {
  return Boolean(rows.bank) || rows.lessons > 0 || rows.bot;
}

function MaintenanceTopBar({ statusUrl }: { statusUrl: string | null }) {
  return (
    <header className="flex h-16 flex-none items-center gap-7 border-b border-cb-border bg-cb-bg/85 px-8 narrow:px-5 vh640:h-12 tabbar:px-4">
      <Link href="/" prefetch={false} aria-label="ReplayChess home" className="flex min-h-11 items-center gap-2.5 text-cb-text no-underline focus-visible:-outline-offset-2">
        <Image src="/chess-logo-bnw.png" alt="" width={36} height={36} className="size-9 vh640:size-7" />
        <span className="font-serif text-[1.375rem] leading-none">ReplayChess</span>
      </Link>
      {statusUrl ? (
        <div className="ml-auto flex items-center gap-2.5">
          <a href={statusUrl} className={buttonVariants({ variant: "text" })} data-testid="maintenance-status-top">
            {MAINTENANCE_COPY.status}
          </a>
        </div>
      ) : null}
    </header>
  );
}

function StillWorks({ rows, onOpen }: { rows: OfflineRowsData; onOpen?: (kind: MaintenanceRowKind) => void }) {
  return (
    <div role="list" aria-label={MAINTENANCE_COPY.stillWorks} data-testid="maintenance-rows" className="flex flex-col border border-cb-border bg-cb-surface">
      {rows.bank ? (
        <div role="listitem">
          <OfflineLinkRow
            href="/train/bank"
            icon={<Crosshair />}
            title={MAINTENANCE_COPY.bank}
            sub={`${rows.bank.due} due · ${rows.bank.saved}`}
            testId="maintenance-row-bank"
            onOpen={() => onOpen?.("bank")}
          />
        </div>
      ) : null}
      {rows.lessons > 0 ? (
        <div role="listitem">
          <OfflineLinkRow
            href="/learn"
            icon={<BookOpen />}
            title={MAINTENANCE_COPY.lessons}
            sub={`${rows.lessons} ${rows.lessons === 1 ? "lesson" : "lessons"} downloaded`}
            testId="maintenance-row-lessons"
            onOpen={() => onOpen?.("lessons")}
          />
        </div>
      ) : null}
      {rows.bot ? (
        <div role="listitem">
          <OfflineLinkRow
            href="/play?tab=bot"
            icon={<Bot />}
            title={MAINTENANCE_COPY.bot}
            sub={MAINTENANCE_COPY.botSub}
            testId="maintenance-row-bot"
            onOpen={() => onOpen?.("bot")}
          />
        </div>
      ) : null}
    </div>
  );
}

export type MaintenanceBodyProps = {
  state: MaintenancePageState;
  notice: SystemNoticeV1 | null;
  nowMs: number;
  rows: OfflineRowsData;
  /** The viewer's zone (the dev route and tests pass a fixed one). */
  timeZone: string;
  /** A polite sentence for screen readers, refreshed every 5 minutes (empty: nothing to say). */
  announcement?: string;
  checking?: boolean;
  onReload?: () => void;
  onOpen?: (kind: MaintenanceRowKind) => void;
};

/** The page body: presentational (the dev route renders every state with fixtures). */
export function MaintenanceBody({ state, notice, nowMs, rows, timeZone, announcement = "", checking = false, onReload, onOpen }: MaintenanceBodyProps) {
  const statusUrl = statusUrlOf(notice);
  const back = state === "back";
  const counting = state === "countdown";
  const left = notice ? msLeft(notice, nowMs) : 0;
  const pct = notice ? Math.round(windowProgress(notice, nowMs) * 100) : 0;
  const showRows = !back && hasMaintenanceRows(rows);

  let lead: string;
  if (back) lead = MAINTENANCE_COPY.backLead;
  else if (!notice) lead = MAINTENANCE_COPY.checking;
  else {
    const message = notice.message.trim();
    const parts = [message && !/[.!?…]$/.test(message) ? `${message}.` : message, backAroundLine(notice, timeZone), MAINTENANCE_COPY.safe];
    lead = parts.filter(Boolean).join(" ");
  }

  return (
    <div data-rc-lock="" data-testid="maintenance-page" data-state={state} className="flex h-dvh flex-col overflow-hidden bg-cb-bg font-sans text-[0.9375rem] leading-normal text-cb-text">
      <MaintenanceTopBar statusUrl={statusUrl} />
      <main className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-8 py-6 narrow:px-5 tabbar:px-4 tabbar:py-4">
        <div
          className={cn(
            "my-auto grid w-full max-w-[980px] items-center gap-12 narrow:gap-6 vh640:gap-3",
            showRows ? "grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] narrow:grid-cols-1" : "max-w-[560px] grid-cols-1",
          )}
        >
          <div className="flex flex-col gap-4 vh640:gap-3">
            {/* "Scheduled maintenance" describes a window; once it is over ("We're Back") the chip goes (FIX-1, UI m1). */}
            {back ? null : (
              <span className="inline-flex min-h-7 items-center gap-1.5 self-start border border-cb-border-strong bg-cb-surface px-2.5 font-mono text-[0.6875rem] font-medium tracking-[0.12em] whitespace-nowrap uppercase">
                <Wrench aria-hidden="true" className="size-3" />
                {MAINTENANCE_COPY.chip}
              </span>
            )}
            <h1 className="m-0 font-serif text-[2.75rem] leading-[1.05] font-normal tracking-[-0.01em] tabbar:text-[2.25rem]">
              {back ? MAINTENANCE_COPY.backTitle : MAINTENANCE_COPY.title}
            </h1>
            <p className="m-0 text-[0.9375rem] leading-[1.55] text-cb-text-secondary" data-testid="maintenance-lead">
              {lead}
            </p>
            {back ? null : (
              <>
                <div className="flex items-baseline gap-3">
                  <span
                    role="timer"
                    aria-live="off"
                    aria-label={MAINTENANCE_COPY.timerLabel}
                    data-testid="maintenance-countdown"
                    className="font-mono text-[2.25rem] [font-variant-numeric:tabular-nums]"
                  >
                    {notice && counting ? formatLeft(left) : "--:--"}
                  </span>
                  <span className="font-mono text-[0.6875rem] font-medium tracking-[0.12em] text-cb-text-secondary uppercase">{MAINTENANCE_COPY.until}</span>
                </div>
                <ProgressBar value={pct} label="Maintenance window elapsed" valueText={`${pct}% of the window`} className="max-w-[420px]" data-testid="maintenance-progress" />
                {state === "overrun" ? (
                  <p role="status" className="m-0 text-[0.9375rem] text-cb-text" data-testid="maintenance-overrun">
                    {statusUrl ? MAINTENANCE_COPY.overrun : MAINTENANCE_COPY.overrunNoStatus}
                  </p>
                ) : null}
              </>
            )}
            <div className="flex flex-wrap items-center gap-2.5">
              {back ? (
                // The icon goes in iconStart: inside the children it sat in the label's grid cell, on its own line (UI m1).
                <Button onClick={onReload} loading={checking} loadingLabel="Reloading…" iconStart={<RotateCcw aria-hidden="true" />} data-testid="maintenance-reload">
                  {MAINTENANCE_COPY.reload}
                </Button>
              ) : rows.bot ? (
                <a href="/play?tab=bot" className={buttonVariants({ variant: "primary" })} data-testid="maintenance-play-bot" onClick={() => onOpen?.("bot")}>
                  <Bot aria-hidden="true" />
                  {MAINTENANCE_COPY.playBot}
                </a>
              ) : null}
              {statusUrl ? (
                <a href={statusUrl} className={buttonVariants({ variant: "secondary" })} data-testid="maintenance-status">
                  {MAINTENANCE_COPY.status}
                  <ArrowUpRight aria-hidden="true" />
                </a>
              ) : null}
            </div>
          </div>
          {showRows ? (
            <div className="flex flex-col gap-2.5">
              <h2 className="m-0 font-mono text-[0.6875rem] leading-[1.3] font-medium tracking-[0.12em] text-cb-text-secondary uppercase">{MAINTENANCE_COPY.stillWorks}</h2>
              <StillWorks rows={rows} onOpen={onOpen} />
              {notice ? <p className="m-0 text-[0.8125rem] text-cb-text-secondary">{footnoteLine(notice)}</p> : null}
            </div>
          ) : null}
        </div>
        <p aria-live="polite" className="sr-only" data-testid="maintenance-announce">
          {announcement}
        </p>
      </main>
    </div>
  );
}

const EMPTY_ROWS: OfflineRowsData = { bank: null, bot: false, lessons: 0, review: null };

/** "About 25 minutes until we’re back." (the polite 5-minute line). */
export function announcementFor(leftMs: number): string {
  if (leftMs <= 0) return "";
  const minutes = Math.max(1, Math.round(leftMs / 60_000));
  return `About ${minutes} ${minutes === 1 ? "minute" : "minutes"} until we’re back.`;
}

/** The live page: the notice from the server, the rows from IndexedDB, a 1 s clock. */
export function MaintenanceView() {
  const [notice, setNotice] = useState<SystemNoticeV1 | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [rows, setRows] = useState<OfflineRowsData>(EMPTY_ROWS);
  const [timeZone, setTimeZone] = useState("UTC");
  const [announcement, setAnnouncement] = useState("");
  const [reloading, setReloading] = useState(false);
  const tracked = useRef(false);
  const state = maintenancePageState(notice, loaded, now);

  // Mount: the notice once, the viewer's zone, the stored rows.
  useEffect(() => {
    const ctrl = new AbortController();
    setTimeZone(viewerTimeZone());
    void fetchNotice({ signal: ctrl.signal }).then((r) => {
      if (ctrl.signal.aborted) return;
      if (r.ok) setNotice(r.notice);
      setLoaded(true);
    });
    void readOfflineSummary()
      .then((s) => {
        if (!ctrl.signal.aborted) setRows(maintenanceRowsFrom(s, Date.now()));
      })
      .catch(() => undefined);
    return () => ctrl.abort();
  }, []);

  // The clock (stops once the window is over).
  useEffect(() => {
    if (state === "back") return;
    const id = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(id);
  }, [state]);

  // The polite line: now, then every 5 minutes while counting down.
  const counting = state === "countdown";
  useEffect(() => {
    if (!counting || !notice) return;
    const say = () => setAnnouncement(announcementFor(msLeft(notice, Date.now())));
    say();
    const id = window.setInterval(say, COUNTDOWN_ANNOUNCE_MS);
    return () => window.clearInterval(id);
  }, [counting, notice]);

  // After the countdown: poll every 15 s while visible.
  const overrun = state === "overrun";
  useEffect(() => {
    if (!overrun) return;
    let live = true;
    const poll = () => {
      if (document.visibilityState !== "visible") return;
      void fetchNotice().then((r) => {
        if (live && r.ok) setNotice(r.notice);
      });
    };
    poll();
    const id = window.setInterval(poll, NOTICE_POLL_MS);
    document.addEventListener("visibilitychange", poll);
    return () => {
      live = false;
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [overrun]);

  // Back after a window this tab saw: reload by itself only while nobody is looking (a visible tab keeps the button).
  const [wasDown, setWasDown] = useState(false);
  if ((state === "countdown" || state === "overrun") && !wasDown) setWasDown(true);
  const back = state === "back" && wasDown;
  useEffect(() => {
    if (!back) return;
    const onHidden = () => {
      if (document.visibilityState === "hidden") window.location.reload();
    };
    onHidden();
    document.addEventListener("visibilitychange", onHidden);
    return () => document.removeEventListener("visibilitychange", onHidden);
  }, [back]);

  useEffect(() => {
    if (tracked.current || !notice) return;
    tracked.current = true;
    track("maintenance_viewed", { mode: notice.mode, affects: [...notice.affects] });
  }, [notice]);

  return (
    <MaintenanceBody
      state={state}
      notice={notice}
      nowMs={now}
      rows={rows}
      timeZone={timeZone}
      announcement={announcement}
      checking={reloading}
      onReload={() => {
        setReloading(true);
        window.location.reload();
      }}
      onOpen={(kind) => track("maintenance_offline_action", { kind })}
    />
  );
}
