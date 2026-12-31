"use client";

// The offline page (phase-11 plan S19, D11, D12; boards V3Offline, V3iPhoneOffline, V3iPadPOffline). The service
// worker serves it (precached) for any document it cannot fetch and has not cached, so it renders with no server data,
// no Clerk and no TanStack Query: the frame and rows come from IndexedDB `rc-offline` (lib/offline/idb.ts, written by
// the product's screens while online), the connection from lib/offline/useOnline.ts (a direct /api/health probe).
//
// States: `offline` (chip "Offline · cached pages still work" / phones "Offline"; Retry + "Retrying on its own in
// 0:15"), `checking` ("Checking…" with a spinner, "Checking the connection", at least 1.4 s), `back_online` (chip
// "Back online", "Reload this page", "Connection restored"). One viewport (lock): the page never scrolls; on short
// screens the "Needs a connection" list and the iPad thumbnails give way (the boards' max-height rules).
//
// Frame: a static copy of the app shell (P1 V3Nav): sidebar or rail on desktop and iPad landscape, top bar + tab bar
// on phones and iPad portrait. Plain links (no prefetch, no router): every target is either a page this member has
// cached (the worker's allow-list) or comes back here.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Image from "next/image";
import { UserRound, WifiOff, Wifi } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { ViewportStage } from "@/components/layout/ViewportStage";
import { destination, destinationHref, tabBarDestinations, topLevelDestinations, type Destination, type NavFlags } from "@/lib/nav/destinations";
import { dayLabel, readOfflineSummary, savedLabel, type OfflineSummary } from "@/lib/offline/idb";
import { OFFLINE_BOT_PLAYABLE } from "@/lib/offline/offline-bot";
import { CHECKING_MIN_MS, mmss, RETRY_EVERY_MS } from "@/lib/offline/onlineReducer";
import { offlineBucket, trackOffline } from "@/lib/offline/telemetry";
import { probeReachability, wasOfflineAtOpen } from "@/lib/offline/reachability";
import { useOnlineState } from "@/lib/offline/useOnline";
import { routeTemplateOf } from "@/lib/analytics/route-template";
import {
  OFFLINE_COPY,
  OfflineAvailableList,
  OfflineNeedsList,
  hasOfflineRows,
  type OfflineItemKind,
  type OfflineRowsData,
} from "./OfflineRows";
import { OfflineBankThumbs } from "./OfflineBankThumbs";

/** The frame's destinations: the viewer's nav flags are unknown offline, so the boards' six (Home … Profile). */
const NAV_FLAGS: NavFlags = { home: true, train: true, "review-v3": true };

export type OfflineViewState = "offline" | "checking" | "back_online";

export type OfflineFrameUser = { ref: string | null; initials: string | null; name: string | null };

/** A route template for telemetry: P1's rule (lib/analytics/route-template.ts, FIX-1), never a name or an id. */
export const pathTemplate = routeTemplateOf;

/** What the rows show, from the stored snapshots (rows with missing data stay hidden). */
export function rowsFromSummary(s: OfflineSummary, now: number): OfflineRowsData {
  return {
    bank: s.bank ? { due: s.bank.due, saved: savedLabel(s.bank.savedAt, now), thumbs: s.bank.thumbs } : null,
    bot: OFFLINE_BOT_PLAYABLE && s.engine !== null,
    lessons: 0,
    review: s.review ? { title: s.review.title, day: dayLabel(s.review.playedAt, now), href: `/review/${s.review.gameRef}` } : null,
  };
}

function Chip({ state, compact }: { state: OfflineViewState; compact: boolean }) {
  if (state === "back_online") {
    return (
      <span data-testid="offline-chip" className="inline-flex min-h-7 items-center gap-1.5 border border-cb-good/50 bg-cb-good-bg px-2.5 font-mono text-[0.6875rem] font-medium tracking-[0.12em] whitespace-nowrap text-cb-good uppercase">
        <Wifi aria-hidden="true" className="size-3" />
        Back online
      </span>
    );
  }
  return (
    <span data-testid="offline-chip" className="inline-flex min-h-7 items-center gap-1.5 border border-cb-warn/55 bg-cb-warn-bg px-2.5 font-mono text-[0.6875rem] font-medium tracking-[0.12em] whitespace-nowrap text-cb-warn uppercase">
      <WifiOff aria-hidden="true" className="size-3" />
      {compact ? "Offline" : "Offline · cached pages still work"}
    </span>
  );
}

function BrandLink({ href, collapse = false }: { href: string; /** The rail hides the wordmark. */ collapse?: boolean }) {
  return (
    <a href={href} aria-label="ReplayChess home" className={`flex min-h-11 min-w-11 items-center gap-2 text-cb-text focus-visible:-outline-offset-2${collapse ? " rail:justify-center" : ""}`}>
      <Image src="/chess-logo-bnw.png" alt="" width={32} height={32} className="size-7 shrink-0" />
      <span className={collapse ? "font-serif text-xl leading-none rail:hidden" : "font-serif text-xl leading-none"}>ReplayChess</span>
    </a>
  );
}

function UserAvatar({ user, size }: { user: OfflineFrameUser; size: 28 | 32 }) {
  // No name or initials (the static frame before the session claims are read): a person glyph, not a "Y" from "You"
  // (FIX-1, verify-1 UI m6).
  if (!user.name && !user.initials) {
    return (
      <span aria-hidden="true" className="inline-flex shrink-0 items-center justify-center rounded-full border border-cb-border-strong bg-cb-fill text-cb-text-soft" style={{ width: size, height: size }}>
        <UserRound size={size === 32 ? 16 : 14} strokeWidth={1.75} />
      </span>
    );
  }
  return (
    <span aria-hidden="true" className="inline-flex shrink-0">
      <Avatar name={user.name ?? user.initials ?? ""} src={null} size={size} variant="gradient" seed={user.ref ?? "offline"} />
    </span>
  );
}

const noopSubscribe = () => () => {};

/**
 * The nav item of the page that could not load (FIX-1, verify-1 UI m6): this frame is the worker's fallback for any
 * member page (`/games` offline shows it), so the current item comes from the address bar, not a fixed "Home". The
 * static HTML marks none; the client marks it after hydration.
 */
function useCurrentHref(): string | null {
  return useSyncExternalStore(noopSubscribe, () => window.location.pathname, () => null);
}

/** The destination's own rule (`/review/<ref>` is Review too), else its href and what sits under it. */
function isCurrent(pathname: string | null, d: Destination, href: string): boolean {
  if (!pathname) return false;
  if (d.key === "profile") return pathname === href || pathname.startsWith(`${href}/`);
  return d.match(pathname, { referenceId: "" });
}

function profileHref(user: OfflineFrameUser): string {
  return user.ref ? destinationHref(destination("profile"), { referenceId: user.ref }) : "/profile";
}

const ITEM =
  "flex min-h-11 items-center gap-3 px-3 text-sm text-cb-text-soft hover:bg-cb-fill hover:text-cb-text aria-[current=page]:bg-cb-accent aria-[current=page]:font-medium aria-[current=page]:text-cb-accent-fg focus-visible:-outline-offset-2 rail:justify-center rail:px-0";

export function OfflineSidebar({ user }: { user: OfflineFrameUser }) {
  const me = { referenceId: user.ref ?? "" };
  const here = useCurrentHref();
  return (
    <nav aria-label="Main navigation" className="flex h-full flex-col gap-4 border-r border-cb-border bg-cb-bg px-3 py-4 text-cb-text rail:px-2 rail:py-3">
      <BrandLink href="/home" collapse />
      <div className="flex flex-col gap-0.5">
        {topLevelDestinations(NAV_FLAGS).map((d) => {
          const Icon = d.icon;
          return (
            <a key={d.key} href={d.key === "profile" ? profileHref(user) : d.href(me)} aria-current={isCurrent(here, d, d.key === "profile" ? profileHref(user) : d.href(me)) ? "page" : undefined} className={ITEM}>
              {Icon ? <Icon aria-hidden="true" size={18} strokeWidth={1.75} className="shrink-0" /> : null}
              <span className="rail:sr-only">{d.label}</span>
            </a>
          );
        })}
      </div>
      <a
        href={profileHref(user)}
        className="mt-auto flex min-h-12 items-center gap-2.5 border-t border-cb-border px-1.5 pt-3 hover:bg-cb-fill focus-visible:-outline-offset-2 rail:justify-center rail:px-0"
      >
        <UserAvatar user={user} size={32} />
        <span className="truncate text-ui text-cb-text rail:sr-only">{user.name ?? "Your profile"}</span>
      </a>
    </nav>
  );
}

export function OfflineTopBar({ user }: { user: OfflineFrameUser }) {
  return (
    <div className="flex h-full items-center gap-2.5 bg-cb-bg px-4 tablet-portrait:border-b tablet-portrait:border-cb-border tablet-portrait:px-6">
      <BrandLink href="/home" />
      <span className="flex-1" />
      {/* The name is the link's text (screen readers), the avatar is decoration: an aria-label that the visible initials
          did not match failed axe label-content-name-mismatch (FIX-1, verify-1 UI m6). */}
      <a href={profileHref(user)} className="inline-flex min-h-11 min-w-11 items-center justify-center focus-visible:-outline-offset-2">
        <UserAvatar user={user} size={32} />
        <span className="sr-only">{user.name ? `Your profile, ${user.name}` : "Your profile"}</span>
      </a>
    </div>
  );
}

export function OfflineTabBar({ user }: { user: OfflineFrameUser }) {
  const items = tabBarDestinations(NAV_FLAGS);
  const me = { referenceId: user.ref ?? "" };
  const here = useCurrentHref();
  return (
    <nav aria-label="Main navigation" className="grid h-full border-t border-cb-border bg-cb-bg" style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}>
      {items.map((d) => {
        const Icon = d.icon;
        return (
          <a
            key={d.key}
            href={d.key === "profile" ? profileHref(user) : d.href(me)}
            aria-current={isCurrent(here, d, d.key === "profile" ? profileHref(user) : d.href(me)) ? "page" : undefined}
            className="flex flex-col items-center justify-center gap-0.5 text-[0.6875rem] text-cb-text-soft aria-[current=page]:font-semibold aria-[current=page]:text-cb-text focus-visible:-outline-offset-2"
          >
            {Icon ? <Icon aria-hidden="true" size={20} strokeWidth={1.75} /> : null}
            <span>{d.label}</span>
          </a>
        );
      })}
    </nav>
  );
}

/** The page body: presentational (the dev route renders every state with fixtures). */
export function OfflineBody({
  state,
  rows,
  retryIn,
  onRetry,
  onOpen,
}: {
  state: OfflineViewState;
  rows: OfflineRowsData;
  /** Seconds to the automatic retry (offline only). */
  retryIn: number;
  /** Absent on the dev route (a fixed state). */
  onRetry?: () => void;
  onOpen?: (kind: OfflineItemKind) => void;
}) {
  const checking = state === "checking";
  const timer = state === "offline" ? `Retrying on its own in ${mmss(retryIn)}` : checking ? "Checking the connection" : "Connection restored";
  return (
    <div data-rc-lock="" data-testid="offline-page" data-state={state} className="relative flex min-h-0 flex-col">
      {/* Phones and iPad portrait: the chip sits in a row under the top bar; elsewhere it floats at the top centre. */}
      <div role="status" className="absolute inset-x-0 top-3 z-[5] flex justify-center tabbar:static tabbar:flex-none tabbar:py-1.5">
        <span className="tabbar:hidden">
          <Chip state={state} compact={false} />
        </span>
        <span className="hidden tabbar:inline">
          <Chip state={state} compact />
        </span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-8 py-6 tabbar:px-4 tabbar:pt-2 tabbar:pb-4 tablet-portrait:px-12">
        <div className="my-auto flex w-[520px] max-w-full flex-col gap-[18px] vh640:gap-3 tablet-portrait:w-[640px] tablet-portrait:gap-5">
          <div className="flex flex-col gap-2.5">
            <span aria-hidden="true" className="inline-flex size-11 items-center justify-center rounded-full bg-cb-surface-elevated">
              <WifiOff className="size-5" />
            </span>
            <h1 className="m-0 font-serif text-[2.75rem] leading-[1.05] font-normal tracking-[-0.01em]">{OFFLINE_COPY.title}</h1>
            <p className="m-0 text-[0.9375rem] leading-[1.55] text-cb-text-secondary" data-testid="offline-lead">
              {hasOfflineRows(rows) ? OFFLINE_COPY.lead : OFFLINE_COPY.leadNoRows}
            </p>
          </div>
          <OfflineAvailableList data={rows} onOpen={onOpen} />
          <OfflineBankThumbs bank={rows.bank} onOpen={() => onOpen?.("bank")} className="hidden tablet-portrait:flex vh700:hidden" />
          <OfflineNeedsList className="vh640:hidden" />
          <div className="flex flex-wrap items-center gap-2.5">
            <Button onClick={onRetry} loading={checking} loadingLabel="Checking…" data-testid="offline-retry">
              {state === "back_online" ? "Reload this page" : "Retry"}
            </Button>
            <span role="timer" aria-live="off" data-testid="offline-timer" className="font-mono text-[0.8125rem] text-cb-text-secondary">
              {timer}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

/** The frame around the body (also used by the dev route). */
export function OfflineFrame({ user, children }: { user: OfflineFrameUser; children: React.ReactNode }) {
  return (
    <ViewportStage nav={<OfflineSidebar user={user} />} topbar={<OfflineTopBar user={user} />} tabbar={<OfflineTabBar user={user} />}>
      {children}
    </ViewportStage>
  );
}

const EMPTY_ROWS: OfflineRowsData = { bank: null, bot: false, lessons: 0, review: null };

/**
 * fix-r14 item 1: served by the worker for another page (the address bar keeps that page's URL), the offline page
 * reloads it by itself this long after the server answers healthy ("Back online" stays readable meanwhile; "Reload this
 * page" does it at once). Not on /offline itself, and not when the server answered with an error (the visitor decides).
 */
export const AUTO_RELOAD_MS = 4_000;

/**
 * The live page: snapshots from IndexedDB, the connection from the probe. The page starts `offline` whatever
 * navigator.onLine says (the worker served it because a document could not be fetched); only a good probe while it is
 * open turns it to `back_online`. Retry and the 15 s timer probe; "Checking…" shows at least 1.4 s.
 */
export function OfflineView() {
  const online = useOnlineState();
  const [summary, setSummary] = useState<OfflineSummary | null>(null);
  const [recovered, setRecovered] = useState(false);
  // fix-r14: the server answered healthy (not only "reachable with an error"): the automatic reload may run.
  const [healthy, setHealthy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [nextRetryAt, setNextRetryAt] = useState(() => Date.now() + RETRY_EVERY_MS);
  const [openedAt] = useState(() => Date.now());
  // Whether this view has seen the app unreachable (see wasOfflineAtOpen; a failed check sets it too).
  const sawOffline = useRef(false);

  // Each Retry (or the automatic retry) asks for one check; the effect runs it.
  const [request, setRequest] = useState(0);
  useEffect(() => {
    if (request === 0) return;
    let live = true;
    const started = Date.now();
    setChecking(true);
    // Any answer from the server means the connection is back (lib/offline/reachability.ts): a 503 offers "Reload
    // this page", which shows the server's real answer, instead of "Retrying" for as long as the server struggles.
    void probeReachability().then(async (reach) => {
      const left = CHECKING_MIN_MS - (Date.now() - started);
      if (left > 0) await new Promise((r) => setTimeout(r, left));
      if (!live) return;
      setChecking(false);
      if (reach === "unreachable") sawOffline.current = true;
      else setRecovered(true);
      if (reach === "healthy") setHealthy(true);
      else setNextRetryAt(Date.now() + RETRY_EVERY_MS);
    });
    return () => {
      live = false;
    };
  }, [request]);

  useEffect(() => {
    let live = true;
    void readOfflineSummary().then((s) => {
      if (live) setSummary(s);
    });
    trackOffline("offline_viewed", { path_template: pathTemplate(window.location.pathname) });
    // Opened while the browser says it is online (a bookmark, a stale tab): check at once instead of claiming
    // "You're Offline" until the first automatic retry (FIX-1, verify-1 UI m6).
    if (navigator.onLine) setRequest((n) => n + 1);
    sawOffline.current = sawOffline.current || wasOfflineAtOpen(navigator.onLine, window.location.pathname);
    return () => {
      live = false;
    };
  }, []);

  // The clock: the countdown text and the automatic retry.
  useEffect(() => {
    if (recovered) return;
    const id = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(id);
  }, [recovered]);
  useEffect(() => {
    if (recovered) return;
    const id = window.setTimeout(() => setRequest((n) => n + 1), Math.max(0, nextRetryAt - Date.now()));
    return () => window.clearTimeout(id);
  }, [nextRetryAt, recovered]);

  // The browser's own `online` event, confirmed by the store's probe.
  useEffect(() => {
    if (online.status === "back_online") {
      sawOffline.current = true; // the store only says "back online" after it was offline
      setRecovered(true);
      setHealthy(true); // the store's probe answered ok
    }
  }, [online.status]);
  useEffect(() => {
    if (!recovered || !healthy || window.location.pathname === "/offline") return;
    const id = window.setTimeout(() => window.location.reload(), AUTO_RELOAD_MS);
    return () => window.clearTimeout(id);
  }, [recovered, healthy]);
  useEffect(() => {
    // fix-r29: only after an offline period. The page opened by its own address while the connection was fine (a
    // bookmark, a stale tab) checks at once and "recovers" without ever having been offline; that sent the event.
    if (recovered && sawOffline.current) trackOffline("offline_back_online", { offline_ms_bucket: offlineBucket(Date.now() - openedAt) });
  }, [recovered, openedAt]);

  const state: OfflineViewState = recovered ? "back_online" : checking ? "checking" : "offline";
  const user: OfflineFrameUser = {
    ref: summary?.ref ?? null,
    initials: summary?.shell?.initials ?? null,
    name: summary?.shell?.name ?? null,
  };
  const rows = summary ? rowsFromSummary(summary, now) : EMPTY_ROWS;

  return (
    <OfflineFrame user={user}>
      <OfflineBody
        state={state}
        rows={rows}
        retryIn={Math.max(0, Math.ceil((nextRetryAt - now) / 1000))}
        onRetry={() => {
          if (state === "back_online") window.location.reload();
          else if (!checking) setRequest((n) => n + 1);
        }}
        onOpen={(kind) => trackOffline("offline_item_opened", { kind })}
      />
    </OfflineFrame>
  );
}
