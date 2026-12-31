"use client";

import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { usePathname, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { useClerk } from "@clerk/nextjs";
import { useTheme } from "next-themes";
import { Command } from "cmdk";
import {
  BookOpen,
  CircleAlert,
  CircleHelp,
  Crown,
  CreditCard,
  History,
  Keyboard,
  LogOut,
  MessageCircle,
  Moon,
  Play,
  Search,
  ShieldCheck,
  Sun,
  Swords,
  Target,
  Trophy,
  UserPlus,
  UserRound,
  WifiOff,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { Spinner } from "@/components/ui/spinner";
import { trackCoach } from "@/lib/analytics/coach-events";
import { trackShell } from "@/lib/analytics/shell-events";
import { coachSuggestionsQuery, useCoachEntry } from "@/lib/api/queries/coach";
import { coachTarget, paletteAskPath, reviewRefOf } from "@/lib/coach/links";
import {
  PALETTE_GROUPS,
  buildPaletteRows,
  filterRows,
  askRowLabel,
  PALETTE_ASK_COPY,
  PALETTE_ASK_PLACEHOLDER,
  PALETTE_PLACEHOLDER,
  type PaletteRow,
} from "@/lib/shell/palette";
// Phase 11 (plan §7.3, WP-D): the palette's server search; today's legend search while NEXT_PUBLIC_PUBLIC_V3 is off.
import { PALETTE_SEARCH_FAILURE_COPY, usePaletteSearch } from "@/lib/api/queries/search";
import type { NavFlags } from "@/lib/nav/destinations";
import { useFlag } from "@/lib/flags/client";
import type { ShellUser } from "@/lib/shell/types";
import { useOnline } from "./use-online";
import { runSignOut } from "./useAccountActions";
import { useDeferredAction } from "./useDeferredAction";

// P7 (phase-07 plan §4.4): the Ask panel loads on the first Tab, so no page pays for it on first load.
const PaletteAsk = dynamic(() => import("./PaletteAsk").then((m) => m.PaletteAsk), { ssr: false });

const ICONS: Record<string, LucideIcon> = {
  play: Play,
  tournaments: Trophy,
  legends: Crown,
  openings: BookOpen,
  weakness: Target,
  profile: UserRound,
  membership: CreditCard,
  "find-opponent": Swords,
  challenge: UserPlus,
  shortcuts: Keyboard,
  admin: ShieldCheck,
  signout: LogOut,
};

/** Server search rows by type (P11 `paletteRowsOf` ids are `<type>-<ref>`); today's legend rows keep the crown. */
const SEARCH_ICONS: Record<string, LucideIcon> = {
  legend: Crown,
  position: Swords,
  opening: BookOpen,
  game: History,
  help: CircleHelp,
};

const ITEM =
  "flex min-h-12 cursor-pointer items-center gap-3 px-4 py-1 text-body text-cb-text data-[selected=true]:bg-cb-fill forced-colors:data-[selected=true]:outline forced-colors:data-[selected=true]:outline-2 focus-visible:-outline-offset-2";

/**
 * ⌘K palette (V3CommandPalette). Rendered on every device; opened by ⌘K/Ctrl+K,
 * `/` on fine pointers, and the sidebar search button. Filtering is ours
 * (lib/shell/palette.ts), so cmdk only handles the listbox and the keys.
 */
export function CommandPalette({
  open,
  onOpenChange,
  user,
  navFlags,
  demo = false,
  onOpenShortcuts,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  user: ShellUser;
  /** The shell's destination flags (P6: the Weakness Profile row with `train` and `weakness`). */
  navFlags?: NavFlags;
  demo?: boolean;
  onOpenShortcuts: () => void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const clerk = useClerk();
  const { resolvedTheme, setTheme } = useTheme();
  const online = useOnline();
  const { defer, onCloseAutoFocus } = useDeferredAction();
  const [query, setQuery] = useState("");
  // P7 (§4.4): Ask mode, for a member with the `coach` flag (`search` otherwise, always).
  const coach = useCoachEntry() && !demo;
  const [mode, setMode] = useState<"search" | "ask">("search");
  // P7: Shift+Tab (or Back) from the Ask panel puts focus back in the search input, not on the dialog (verify-2 UI-3).
  const searchInput = useRef<HTMLInputElement>(null);
  const backToSearch = useRef(false);
  useEffect(() => {
    if (mode !== "search" || !backToSearch.current) return;
    backToSearch.current = false;
    searchInput.current?.focus();
  }, [mode]);
  const qc = useQueryClient();
  // Phase 8 L7: with `learn-v3` on the legend rows come from the catalogue (lib/api/queries/search.ts).
  const catalogLegends = useFlag("learn-v3");
  // Set when a row navigates: focus moves to #main once the pathname changes.
  const navigatedFrom = useRef<string | null>(null);
  const skipFocusRestore = useRef(false);

  const q = query.trim();
  const theme = resolvedTheme === "dark" ? "dark" : "light";
  const rows = filterRows(
    buildPaletteRows({ me: { referenceId: user.referenceId }, isAdmin: user.isAdmin, theme, demo, flags: navFlags }),
    query,
  );

  // §5.5: opening the palette warms the Ask chips (CO-8, 10 min fresh in memory); never offline.
  useEffect(() => {
    if (open && coach && online) void qc.prefetchQuery(coachSuggestionsQuery());
  }, [open, coach, online, qc]);

  useEffect(() => {
    if (navigatedFrom.current === null || navigatedFrom.current === pathname) return;
    navigatedFrom.current = null;
    document.getElementById("main")?.focus({ preventScroll: true });
  }, [pathname]);

  const {
    state: legendState,
    rows: legendHits,
    heading: searchHeading,
    loadingLabel,
    failure: searchFailure,
    retry: retrySearch,
    searchNow,
  } = usePaletteSearch({ open, query: q, demo, online, catalogLegends });
  const allRows = [...rows, ...legendHits];
  const empty = allRows.length === 0 && legendState !== "loading" && legendState !== "offline" && legendState !== "error";
  // Enter while "Searching…" with no row to select (staging 2026-12-03 M3: a dead key): remember the query and open its
  // first result when it arrives; a failure or an empty answer drops the wish.
  const [enterFor, setEnterFor] = useState<string | null>(null);
  const pendingEnter = enterFor !== null && enterFor === q ? enterFor : null;
  if (enterFor !== null && (enterFor !== q || legendState === "error" || legendState === "offline" || legendState === "none")) {
    setEnterFor(null);
  }
  const firstHit = legendHits[0];
  // The newest select() (a plain function of each render) for the arrival effect below.
  const selectLatest = useRef<(row: PaletteRow) => void>(() => {});
  useEffect(() => {
    selectLatest.current = select;
  });
  useEffect(() => {
    if (pendingEnter === null || legendState !== "rows") return;
    setEnterFor(null);
    if (firstHit) selectLatest.current(firstHit);
  }, [pendingEnter, legendState, firstHit]);

  function setOpen(next: boolean) {
    if (!next) {
      setQuery("");
      setMode("search");
      setEnterFor(null);
    }
    onOpenChange(next);
  }

  /** Ask (§4.4): the game's thread on a review page (at the board's move), the general thread elsewhere. */
  function ask(question: string, suggested: boolean) {
    const href = paletteAskPath({ pathname, search: window.location.search, q: question, target: coachTarget() });
    trackCoach("palette_ask", { q_len: Math.min(500, question.length), suggested, from_review: reviewRefOf(pathname) !== null });
    navigatedFrom.current = pathname;
    skipFocusRestore.current = true;
    setOpen(false);
    router.push(href);
  }

  function select(row: PaletteRow) {
    trackShell(
      {
        name: "shell_palette_command",
        id: row.group === "legends" ? "legend" : row.id,
        group: row.group,
        queryLength: q.length,
      },
      { demo },
    );
    if (row.href) {
      const href = row.href;
      navigatedFrom.current = pathname;
      skipFocusRestore.current = true;
      setOpen(false);
      router.push(href);
      return;
    }
    if (row.action === "shortcuts") {
      trackShell({ name: "shell_shortcuts_opened", via: "palette" }, { demo });
      defer(onOpenShortcuts);
      setOpen(false);
      return;
    }
    if (row.action === "theme") {
      setOpen(false);
      setTheme(theme === "dark" ? "light" : "dark");
      return;
    }
    if (row.action === "signout" && !demo) {
      setOpen(false);
      void runSignOut(clerk, undefined, user.referenceId);
    }
  }

  function handleCloseAutoFocus(event: Event) {
    onCloseAutoFocus(event);
    if (skipFocusRestore.current) {
      skipFocusRestore.current = false;
      event.preventDefault();
    }
  }

  const renderRow = (row: PaletteRow) => {
    const Icon =
      row.group === "legends"
        ? (SEARCH_ICONS[row.id.slice(0, row.id.indexOf("-"))] ?? Crown)
        : row.id === "theme"
          ? theme === "dark"
            ? Sun
            : Moon
          : (ICONS[row.id] ?? Search);
    return (
      <Command.Item
        key={row.id}
        value={row.id}
        onSelect={() => select(row)}
        data-testid={`palette-item-${row.id}`}
        className={ITEM}
      >
        <Icon aria-hidden="true" size={16} strokeWidth={2} className="shrink-0 text-cb-text-soft" />
        {/* fix-r8 (A9, staging 59201199 at 360: a game row's hint "Game · Lost · 17 Dec 2026, 15:13:48 · 1 move" took the
            whole row and the title, the opponent, shrank to "v…" or nothing): below 640 px the hint goes under the
            title; wider, it stays on the right but may give way (truncated) before the title does. */}
        <span className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:gap-3">
          <span className="min-w-0 truncate sm:flex-1" data-palette-title="">{row.title}</span>
          {/* fix-r9 item 8 (360 px: "…14:28:27…" cut, the move count lost): under the title it wraps whole; beside it, it truncates. */}
          {row.hint ? <span className="min-w-0 font-mono text-xs text-cb-text-soft [overflow-wrap:anywhere] sm:max-w-[60%] sm:shrink-0 sm:truncate" data-palette-hint="">{row.hint}</span> : null}
        </span>
      </Command.Item>
    );
  };

  const GROUP =
    "[&_[cmdk-group-heading]]:text-overline [&_[cmdk-group-heading]]:px-4 [&_[cmdk-group-heading]]:pt-2.5 [&_[cmdk-group-heading]]:pb-1";

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        size="lg"
        align="top"
        hideTitle
        title="Command Palette"
        hideClose
        data-testid="command-palette"
        data-rc-shell-dialog=""
        onCloseAutoFocus={handleCloseAutoFocus}
        className="overflow-hidden"
      >
        {mode === "ask" && coach ? (
          <PaletteAsk
            query={query}
            online={online}
            onBack={() => {
              backToSearch.current = true;
              setMode("search");
            }}
            onAsk={ask}
          />
        ) : (
        <Command shouldFilter={false} loop={false} label="Command Palette" className="flex min-h-0 flex-1 flex-col">
          <div className="flex items-center gap-2.5 border-b border-cb-border px-4">
            <Search aria-hidden="true" size={18} className="shrink-0 text-cb-text-soft" />
            <Command.Input
              ref={searchInput}
              value={query}
              onValueChange={setQuery}
              onKeyDown={(e) => {
                // P7: Tab switches to Ask mode (the board's key), only while the Ask row is enabled.
                if (e.key === "Tab" && !e.shiftKey && coach && online) {
                  e.preventDefault();
                  setMode("ask");
                }
                // Enter with no row to select: while searching it opens the first result once it arrives; on a
                // failed search it retries (cmdk keeps Enter whenever a row is highlighted).
                // The rows on screen always answer the typed query (lib/api/queries/search.ts), so the pending Enter
                // opens a result of exactly this query; before the debounce fired the search starts now (fix-r2).
                if (e.key === "Enter" && !e.nativeEvent.isComposing && allRows.length === 0) {
                  if (legendState === "loading") {
                    e.preventDefault();
                    setEnterFor(q);
                    searchNow();
                  } else if (legendState === "error") {
                    e.preventDefault();
                    retrySearch();
                  }
                }
              }}
              data-testid="command-palette-input"
              placeholder={coach ? PALETTE_ASK_PLACEHOLDER : PALETTE_PLACEHOLDER}
              className="h-14 min-w-0 flex-1 border-0 bg-transparent p-0 text-base text-cb-text placeholder:text-cb-text-soft focus:outline-none"
            />
            <Kbd>Esc</Kbd>
          </div>
          {/* The scroller holds the listbox and, after it, the status lines: a listbox may only own options and groups
              (axe aria-required-children; P7's Ask makes the "no match" state common). */}
          <div className="min-h-0 flex-1 overflow-y-auto pb-2">
          <Command.List>
            {PALETTE_GROUPS.filter((g) => g.id !== "legends").map((g) => {
              const groupRows = rows.filter((r) => r.group === g.id);
              if (!groupRows.length) return null;
              return (
                <Command.Group key={g.id} heading={g.heading} className={GROUP}>
                  {groupRows.map(renderRow)}
                </Command.Group>
              );
            })}
            {legendState === "rows" && legendHits.length ? (
              <Command.Group heading={searchHeading} className={GROUP}>
                {legendHits.map(renderRow)}
              </Command.Group>
            ) : null}
          </Command.List>
            {legendState === "loading" ? (
              <div
                data-testid="palette-legends-loading"
                className="flex items-center gap-2.5 px-4 py-3 text-ui text-cb-text-soft"
              >
                <Spinner size="sm" />
                {pendingEnter !== null ? "Opening the first result…" : loadingLabel}
              </div>
            ) : null}
            {legendState === "error" && searchFailure ? (
              <div
                role="status"
                data-testid="palette-search-error"
                data-failure={searchFailure}
                className="flex items-center gap-2.5 px-4 py-2 text-ui text-cb-text-soft"
              >
                <CircleAlert aria-hidden="true" size={14} className="shrink-0" />
                <span className="min-w-0 flex-1">{PALETTE_SEARCH_FAILURE_COPY[searchFailure]}</span>
                <Button variant="text" size="sm" onClick={retrySearch} data-testid="palette-search-retry">
                  Retry
                </Button>
              </div>
            ) : null}
            {legendState === "offline" ? (
              <div
                data-testid="palette-legends-offline"
                className="flex items-center gap-2.5 px-4 py-3 text-ui text-cb-text-soft"
              >
                <WifiOff aria-hidden="true" size={14} />
                Search needs a connection
              </div>
            ) : null}
            {empty ? (
              <p data-testid="palette-empty" className="px-4 py-5 text-cb-text-soft">
                {coach ? PALETTE_ASK_COPY.noMatch : "No pages or actions match."}
              </p>
            ) : null}
          </div>
          {coach ? (
            <button
              type="button"
              onClick={() => setMode("ask")}
              disabled={!online}
              aria-keyshortcuts="Tab"
              data-testid="palette-ask-row"
              className="flex min-h-12 w-full items-center gap-3 border-t border-cb-border px-4 py-1 text-left text-body text-cb-text hover:bg-cb-fill disabled:cursor-not-allowed disabled:text-cb-text-soft focus-visible:-outline-offset-2"
            >
              <MessageCircle aria-hidden="true" size={16} strokeWidth={2} className="shrink-0 text-cb-text-soft" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{askRowLabel(query)}</span>
                <span className="truncate text-xs text-cb-text-soft">{online ? PALETTE_ASK_COPY.rowHint : PALETTE_ASK_COPY.offline}</span>
              </span>
              <Kbd>Tab</Kbd>
            </button>
          ) : null}
          <div
            aria-hidden="true"
            className="flex gap-4 border-t border-cb-border px-4 py-2 text-xs text-cb-text-soft vh640:hidden"
          >
            {coach ? PALETTE_ASK_COPY.footer : "↑ ↓ move · ↵ open · Esc close"}
          </div>
        </Command>
        )}
      </DialogContent>
    </Dialog>
  );
}
