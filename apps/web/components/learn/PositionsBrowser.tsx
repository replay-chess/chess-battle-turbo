"use client";

/**
 * PositionsBrowser (phase-08 plan S1, `V3TryCatalogue`): the legend positions catalogue's one island. The static page
 * hands it the practice set (≤ 50 `PositionCard`s, no spoilers); everything after paint happens here, with no request:
 *
 * - selection: the first available position, or `?p=<slug>`; rows, ↑/↓/Home/End on the listbox change it in place
 *   and the URL follows through `history.replaceState` (no RSC request); Enter = the CTA, Shift+Enter = See Details,
 *   `F` flips the board;
 * - the theme filter (`?t=sacrifice,attack`, any of the chosen themes), its count on the Filter button, and the
 *   `filter_empty` card;
 * - availability (D8-17): an item whose `availableFrom` is still in the future is in the HTML but `hidden`; the island
 *   re-evaluates against the clock after mount and every minute while the tab is visible, and the count updates in an
 *   `aria-live` region;
 * - offline (interface-check §0.24: the service worker caches no documents, so there is no "available offline" map):
 *   a warn banner and the Play CTA disabled as "Connect to Start a Game";
 * - telemetry: `legend_catalogue_viewed` once, `legend_catalogue_filtered` (1 s debounce), `legend_position_selected`,
 *   `legend_cta_clicked` / `learn_paywall_hit` on the CTA.
 *
 * Layout: `BoardStage` (hub aside) — the meta line in the top bar, the featured board (P4's `StaticBoard`, no chess.js)
 * and the aside (title + Filter, the selected card, the list in a `ScrollRegion`). In stack mode (phones, iPad
 * portrait) the aside scrolls as one region and the CTA bar is pinned at the bottom.
 */
import { Suspense, useEffect, useRef, useState } from "react";
import "./positions-browser.css";
import dynamic from "next/dynamic";
import Link from "next/link";
import { ArrowRight, WifiOff } from "lucide-react";
import type { PositionCard } from "@repo/contracts/http/catalog";
import { BoardStage } from "@/components/layout/BoardStage";
import { ScrollRegion } from "@/components/layout/ScrollRegion";
import { StaticBoard } from "@/components/board/StaticBoard";
import { useOnline } from "@/components/shell/use-online";
import { Button } from "@/components/ui/button";
import { EnginePrefetch } from "./EnginePrefetch";
import { sideName, tcLabel, themeLabel } from "./legend-format";
import { trackCtaClick, trackLearn, visitorNow } from "./learn-telemetry";
import { MemberCta } from "./MemberCta";
import { PositionRow } from "./PositionRow";
import {
  browserSearch,
  countLabel,
  isAvailable,
  metaLine,
  parseBrowserParams,
  resolveSelection,
  stepSelection,
  themeChips,
  visibleItems,
} from "./positions-view";

// The filter popover (Radix Popover + Toggle) loads in its own chunk: it is SSR'd as usual, but stays out of the
// page's first-load JS (§9.5 public-page budget, ≤ 40 kB page-specific).
// Off the default path (offline or a failed load; no position matches the filter): loaded when shown, server-rendered
// when the page opens in that state (ci-resume, the §9.5 page-specific budget).
// fix-r20 item 2: these two are what the page shows when the network or a filter leaves it with nothing to load, so they
// must never wait on the network themselves. Offline, the Banner's chunk could not load: it suspended the route, whose
// loading.tsx then replaced the whole catalogue with the skeleton (no banner, no list). Their chunks are fetched once
// the page is up (idle), and each renders inside its own Suspense, so a chunk that cannot load hides only itself.
const loadBanner = () => import("@/components/ui/banner");
const loadEmptyState = () => import("@/components/ui/empty-state");
const Banner = dynamic(() => loadBanner().then((m) => m.Banner));
const EmptyState = dynamic(() => loadEmptyState().then((m) => m.EmptyState));
const FilterPopover = dynamic(() => import("@/components/ui/filter-popover").then((m) => m.FilterPopover));
const Chip = dynamic(() => import("@/components/ui/chip").then((m) => m.Chip));

export { browserSearch, countLabel, isAvailable, metaLine, parseBrowserParams, resolveSelection, stepSelection, themeChips, visibleItems };


const optionId = (slug: string) => `pos-opt-${slug}`;
const opposite = (s: "w" | "b") => (s === "w" ? "b" : "w");
const MINUTE = 60_000;

function typingIn(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
}

// ── the island ───────────────────────────────────────────────────────────────────────────────────────────────────

export type PositionsBrowserProps = {
  /** The practice set in `practiceOrder` (every item, upcoming ones included). */
  items: PositionCard[];
  /** Display titles by slug ("Kasparov vs Topalov"); a missing one reads "{white} vs {black}". */
  titles: Record<string, string>;
  /** When the static HTML was rendered (ms): the first render's clock, so hydration matches the HTML. */
  renderedAt: number;
};

export function PositionsBrowser({ items, titles, renderedAt }: PositionsBrowserProps) {
  const [now, setNow] = useState(renderedAt);
  const [requested, setRequested] = useState<string | null>(null);
  const [themes, setThemes] = useState<string[]>([]);
  const [flipped, setFlipped] = useState(false);
  const [probedOnline, setProbedOnline] = useState(false);
  // fix-r20 item 2: the off-path chunks are in the browser before the connection can go (idle, after the first paint).
  useEffect(() => {
    const run = () => void Promise.all([loadBanner(), loadEmptyState()]).catch(() => {});
    const idle = (window as { requestIdleCallback?: (cb: () => void) => number }).requestIdleCallback;
    if (idle) idle(run);
    else window.setTimeout(run, 1_000);
  }, []);
  const navigatorOnline = useOnline();
  const online = navigatorOnline || probedOnline;
  const [ready, setReady] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const urlReady = useRef(false);
  const revealSelected = useRef(false);

  const available = visibleItems(items, [], now);
  const visible = visibleItems(items, themes, now);
  const selectedSlug = resolveSelection(visible, requested) ?? resolveSelection(available, requested);
  const selected = items.find((i) => i.slug === selectedSlug) ?? null;
  const chips = themeChips(available);

  // After mount: the real clock, the URL state, the view event; then the clock every minute while visible.
  useEffect(() => {
    const fromUrl = parseBrowserParams(window.location.search);
    setRequested(fromUrl.slug);
    setThemes(fromUrl.themes);
    setNow(Date.now());
    urlReady.current = true;
    setReady(true);
    trackLearn("legend_catalogue_viewed", { count: Math.min(500, visibleItems(items, [], Date.now()).length), visitor: visitorNow() });
    const tick = () => {
      if (document.visibilityState === "visible") setNow(Date.now());
    };
    const timer = window.setInterval(tick, MINUTE);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [items]);

  // The URL follows the state without an RSC request.
  useEffect(() => {
    if (!urlReady.current) return;
    const search = browserSearch(window.location.search, { slug: requested, themes });
    if (search !== window.location.search) window.history.replaceState(window.history.state, "", `${window.location.pathname}${search}${window.location.hash}`);
  }, [requested, themes]);

  // `legend_catalogue_filtered`, debounced 1 s.
  const themesKey = themes.join(",");
  const results = visible.length;
  useEffect(() => {
    if (!urlReady.current || !themesKey) return;
    const t = window.setTimeout(() => trackLearn("legend_catalogue_filtered", { themes_count: themesKey.split(",").length, results }), 1_000);
    return () => window.clearTimeout(t);
  }, [themesKey, results]);

  // `F` flips the board (not while typing, not with a modifier).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== "f" && e.key !== "F") || e.metaKey || e.ctrlKey || e.altKey || typingIn(e.target)) return;
      setFlipped((f) => !f);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // A keyboard step brings the new option fully into the list's region once it has rendered: the selected block above
  // the list changes height with the selection, so scrolling before the render left the row cut off (FIX-2, R2-1).
  useEffect(() => {
    if (!revealSelected.current || !selectedSlug) return;
    revealSelected.current = false;
    document.getElementById(optionId(selectedSlug))?.scrollIntoView({ block: "nearest" });
  }, [selectedSlug]);

  // A Retry that reached the server outlives `navigator.onLine` only until the browser reports offline again.
  useEffect(() => {
    if (!navigatorOnline) setProbedOnline(false);
  }, [navigatorOnline]);

  if (items.length === 0) {
    return (
      <EmptyState
        title="No positions yet"
        body="The legend positions are being prepared. Meet the legends in the meantime."
        primary={
          <Button asChild>
            <Link href="/legends">Browse Legends</Link>
          </Button>
        }
        // FIX-3: on a very short viewport (a phone at 150 % zoom, 262×439) the decorative ghost rows go and the padding
        // halves, so "Browse Legends" stays on screen and the document never scrolls.
        className="[@media(max-height:480px)]:py-6 [@media(max-height:480px)]:[&>[aria-hidden]]:hidden"
        data-testid="positions-empty"
      />
    );
  }

  const select = (slug: string | null) => {
    if (!slug) return;
    setRequested(slug);
    setFlipped(false);
    if (slug !== selectedSlug) trackLearn("legend_position_selected", { slug, source: "catalogue" });
  };

  const onListKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const delta = { ArrowDown: 1, ArrowUp: -1, Home: -Infinity, End: Infinity }[e.key];
    if (delta !== undefined) {
      e.preventDefault();
      const next = stepSelection(visible, selectedSlug, delta);
      if (next) revealSelected.current = true;
      select(next);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const target = e.shiftKey ? "positions-details" : "positions-cta";
      document.querySelector<HTMLElement>(`[data-testid="${target}"]:not([aria-disabled="true"])`)?.click();
    }
  };

  const retry = async () => {
    try {
      const res = await fetch("/api/health", { cache: "no-store" });
      if (res.ok) setProbedOnline(true);
    } catch {
      setProbedOnline(false);
    }
  };

  const toggleTheme = (key: string) => setThemes((t) => (t.includes(key) ? t.filter((x) => x !== key) : [...t, key]));
  const orientation = selected ? (flipped ? opposite(selected.heroSide) : selected.heroSide) : "w";
  const playHref = selected ? `/play/legend/${selected.slug}?entry=catalogue` : "/legends/positions";
  const detailsHref = selected ? `/legends/positions/${selected.slug}` : "/legends/positions";

  const cta = (bar: boolean) =>
    online ? (
      <EnginePrefetch>
        <MemberCta
          memberHref={playHref}
          memberLabel="Play vs Bot"
          size="md"
          block={bar}
          iconEnd={<ArrowRight aria-hidden="true" />}
          onNavigate={(kind) => selected && trackCtaClick("catalogue", "play", selected.slug, kind)}
          data-testid={bar ? "positions-bar-cta" : "positions-cta"}
        />
      </EnginePrefetch>
    ) : (
      <Button size="md" block={bar} disabled data-testid={bar ? "positions-bar-cta-offline" : "positions-cta-offline"}>
        Connect to Start a Game
      </Button>
    );

  // One Filter per layout: next to the h1 in side mode and on tablets, in the list header on phones (plan S1 P/A). Each
  // copy is display:none in the other layout, and the phone copy has its own test ids.
  const filter = (where: "side" | "phone") => (
    <div className={where === "side" ? "tabbar:hidden" : "hidden tabbar:block"}>
      <FilterPopover
        count={themes.length}
        title="Filter positions"
        width={280}
        showLabel={`Show ${countLabel(visible.length)}`}
        onClearAll={() => setThemes([])}
        data-testid={where === "side" ? "positions-filter" : "positions-filter-phone"}
        contentTestId={where === "side" ? "positions-filter-popover" : "positions-filter-popover-phone"}
      >
        <span className="font-mono text-label font-medium tracking-[0.12em] text-cb-text-soft uppercase">Theme</span>
        <div className="flex flex-wrap gap-1.5">
          {chips.map((c) => (
            <Chip key={c.key} size="sm" pressed={themes.includes(c.key)} onPressedChange={() => toggleTheme(c.key)} data-testid={`positions-theme-${c.key}`}>
              {themeLabel(c.key)}
            </Chip>
          ))}
        </div>
      </FilterPopover>
    </div>
  );

  const details = (bar: boolean) => (
    <Button asChild variant="secondary" size="md">
      {/* No prefetch while offline: the selection moves the href, and a prefetch that cannot reach the server is
          logged as an error by Next (nothing navigates). */}
      <Link href={detailsHref} prefetch={online ? undefined : false} data-testid={bar ? "positions-bar-details" : "positions-details"}>
        See Details
      </Link>
    </Button>
  );

  return (
    <div className="rc-learn-s1 grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)]" data-testid="positions-browser" data-selected={selectedSlug ?? ""} data-ready={ready || undefined}>
      <div>
        {!online ? (
          <Suspense fallback={null}>
            <Banner
            tone="warn"
            icon={<WifiOff />}
            className="mx-8 mt-3 narrow:mx-5 tabbar:mx-4"
            action={
              <Button variant="text" size="sm" onClick={retry}>
                Retry
              </Button>
            }
            data-testid="positions-offline"
          >
            You&apos;re offline. This page still works; playing and opening new pages need a connection.
            </Banner>
          </Suspense>
        ) : null}
      </div>
      <BoardStage
        label="Featured position"
        asideWidth="hub"
        top={
          selected ? (
            <div className="flex w-full items-baseline justify-between gap-3" data-testid="positions-meta">
              <span className="truncate font-mono text-label font-medium tracking-[0.12em] text-cb-text-soft uppercase">{metaLine(selected)}</span>
              <span className="shrink-0 font-mono text-xs text-cb-text-soft">{sideName(selected.sideToMove)} to move</span>
            </div>
          ) : undefined
        }
        board={
          selected ? (
            <StaticBoard fen={selected.fen} orientation={orientation} label={selected.label} data-testid="positions-board" />
          ) : null
        }
        aside={
          <ScrollRegion label="Legend positions" className="flex h-full flex-col gap-3.5 overflow-visible tabbar:gap-3 tabbar:overflow-y-auto tabbar:px-4 tabbar:pt-2">
            {/* Phones (plan S1 P/A): the h1 is visually hidden (still the page's one h1) and the Filter sits in the list
                header, so the selected block and three rows fit above the CTA bar. */}
            <div className="flex flex-wrap items-center gap-2.5 tabbar:-mb-3 tabbar:h-0">
              <h1 className="m-0 font-serif text-[2.25rem]/none font-normal tracking-[-0.01em] tabbar:sr-only">Legend Positions</h1>
              <span className="flex-1" />
              {filter("side")}
            </div>

            {selected ? (
              <section aria-label="Selected position" className="flex shrink-0 flex-col gap-2.5 border border-cb-border bg-cb-surface p-4 vh620:gap-1.5 vh620:p-3 tabbar:gap-1.5 tabbar:p-3" data-testid="positions-selected">
                <h2 className="m-0 text-xl/[1.25] font-medium vh620:truncate vh620:text-base/[1.375] tabbar:truncate tabbar:text-base/[1.375]" data-testid="positions-selected-title">
                  {titles[selected.slug] ?? `${selected.white} vs ${selected.black}`}
                </h2>
                {selected.blurb ? <p className="m-0 text-cb-text-soft vh620:line-clamp-1 vh620:text-ui tabbar:line-clamp-2 tabbar:text-ui">{selected.blurb}</p> : null}
                <div className="flex flex-wrap items-center gap-2" data-rc-side-only="">
                  {cta(false)}
                  {details(false)}
                  <span className="font-mono text-xs text-cb-text-soft vh700:hidden">{tcLabel(selected.tc)} · reviewed by the coach</span>
                </div>
              </section>
            ) : null}

            <section aria-labelledby="positions-list-h" className="flex min-h-0 flex-1 flex-col border border-cb-border bg-cb-surface tabbar:flex-none">
              <div className="flex items-center justify-between border-b border-cb-border px-3.5 py-2.5 tabbar:py-1">
                <h2 id="positions-list-h" className="m-0 font-mono text-label font-medium tracking-[0.12em] text-cb-text-soft uppercase">
                  Featured positions
                </h2>
                <span className="flex items-center gap-2">
                  <span className="font-mono text-xs text-cb-text-soft" aria-live="polite" data-testid="positions-count">
                    {countLabel(visible.length)}
                  </span>
                  {filter("phone")}
                </span>
              </div>
              {visible.length === 0 ? (
                <Suspense fallback={null}>
                <EmptyState
                  size="card"
                  title="No positions match these themes"
                  className="border-0"
                  primary={
                    <Button variant="secondary" size="md" onClick={() => setThemes([])}>
                      Clear Filters
                    </Button>
                  }
                  data-testid="positions-filter-empty"
                />
                </Suspense>
              ) : null}
              <ScrollRegion label="Featured positions list" className="flex-1 tabbar:overflow-visible">
                <div
                  ref={listRef}
                  role="listbox"
                  aria-label="Featured positions"
                  aria-activedescendant={selectedSlug && visible.some((v) => v.slug === selectedSlug) ? optionId(selectedSlug) : undefined}
                  tabIndex={visible.length ? 0 : -1}
                  onKeyDown={onListKey}
                  // Tailwind 4: `outline-none` sets the outline style to none, which `outline-2` keeps; the focus ring needs
                  // its own `outline-solid` or it never shows (WCAG 2.4.7).
                  className="outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cb-text"
                  data-testid="positions-list"
                >
                  {items.map((it) => {
                    const shown = visible.includes(it);
                    const upcoming = !isAvailable(it, now);
                    if (!shown && !upcoming) return null;
                    return (
                      <PositionRow
                        key={it.slug}
                        id={optionId(it.slug)}
                        role="option"
                        aria-selected={it.slug === selectedSlug}
                        selected={it.slug === selectedSlug}
                        position={it}
                        title={titles[it.slug]}
                        hidden={!shown}
                        data-available-from={upcoming ? it.availableFrom ?? undefined : undefined}
                        className="min-h-[68px] px-3.5 vh620:min-h-14"
                        onClick={() => {
                          select(it.slug);
                          listRef.current?.focus({ preventScroll: true });
                        }}
                      />
                    );
                  })}
                </div>
              </ScrollRegion>
              <p className="m-0 shrink-0 border-t border-cb-border px-3.5 py-2.5 text-ui text-cb-text-soft vh700:hidden tabbar:hidden">
                Every practice game is saved and reviewed by the coach, and its mistakes join your Mistake Bank.
              </p>
            </section>
          </ScrollRegion>
        }
        footer={
          <div className="flex w-full items-center gap-2 border-t border-cb-border bg-cb-bg px-4 py-1.5" data-testid="positions-cta-bar">
            <div className="min-w-0 flex-1">{cta(true)}</div>
            {details(true)}
          </div>
        }
      />
    </div>
  );
}
