"use client";
// `/tournaments` (phase-12 plan §4.1, §5.2, §5.10; boards V4Tournaments `default | loading | empty | error | free`,
// V4TournamentsEmpty and the iPhone, Android and iPad list boards). The page (P12-E2) seeds the default tab's page 1,
// the counts and TOU-13 from the server DAL; this screen keeps the tab and the selection in the URL (`replaceState`, no
// RSC round trip), loads an unseeded tab with the previous rows dimmed, merges "YOU'RE IN", re-derives every pill on the
// shared ticker and refetches the tab once, 3 s after a visible row crosses a phase boundary (no polling, §5.9).
import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link2, Trophy } from "lucide-react";
import type { MyTournamentsData, TournamentCard } from "@repo/contracts/http/tournaments";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { qk } from "@/lib/api/keys";
import { EMPTY_TAB, EMPTY_TAB_BODY, TAB_LABEL, TOURNAMENT_BUTTONS as B, TOURNAMENT_COPY as C, TOURNAMENT_HEADINGS as H, whenLabel } from "../copy";
import { useAutojoinArming } from "../autojoin";
import { asideCta, displayPhase, LIST_TABS, mergeMine, nextBoundary, type ListTab, type ListViewState } from "../derive";
import { LIST_SHORTCUTS, useScreenKeys, useShortcutSection } from "../keys";
import { trackTournament, useTournamentView } from "../telemetry";
import { CTA_EVENT } from "../components/TournamentAside";
import { listCards, myTournamentsQuery, tournamentDetailQuery, tournamentListQuery, type ListPage } from "../queries";
import { useNow } from "../useNow";
import { useLabelTimeZone } from "../useTimeZone";
import { InvitePasteDialog } from "../components/InvitePasteDialog";
import { gatedCta, TournamentAside } from "../components/TournamentAside";
import { TournamentRow } from "../components/TournamentRow";
import type { TournamentViewer } from "./types";
import "../tournaments.css";

// Off the default path (the cancelled-arena notice, an empty tab): loaded when shown, server-rendered when the page
// opens in that state (ci-resume, the §9.5 /tournaments route JS ≤ 25 kB).
const Banner = dynamic(() => import("@/components/ui/banner").then((m) => m.Banner));
const EmptyState = dynamic(() => import("@/components/ui/empty-state").then((m) => m.EmptyState));


/** Refetch a tab this long after a visible row crossed a phase boundary (the server has caught up by then, §5.2). */
export const BOUNDARY_REFETCH_MS = 3_000;
/** The phase boundary timer never waits longer than this (a later boundary is re-armed by the next render). */
const MAX_BOUNDARY_WAIT_MS = 6 * 3_600_000;

export type TournamentsScreenProps = {
  tab: ListTab;
  /** `?t=<slug>`; falls back to row 0. */
  selected: string | null;
  /** Page 1 of `tab` from the RSC (with `counts`). */
  page: ListPage | null;
  mine: MyTournamentsData | null;
  viewer: TournamentViewer;
  serverNow: number;
  /** `/dev/ui/tournaments`: a fixed state and clock, no requests. */
  demo?: { state: ListViewState; frozenNow: number; pages: Record<ListTab, ListPage> };
};

function GhostRows() {
  return (
    <div aria-busy="true" data-testid="tournaments-loading" className="min-h-0 overflow-hidden">
      {Array.from({ length: 9 }, (_, i) => (
        <div key={i} className="tn-sk" aria-hidden="true">
          <Skeleton className="size-14" />
          <span className="flex flex-col gap-2">
            <Skeleton className="h-3 w-1/2" />
            <Skeleton className="h-2.5 w-[70%]" />
          </span>
          <Skeleton className="h-5 w-15" />
        </div>
      ))}
    </div>
  );
}

export function TournamentsScreen({ tab: initialTab, selected: initialSelected, page, mine, viewer, serverNow, demo }: TournamentsScreenProps) {
  const router = useRouter();
  useAutojoinArming();
  const qc = useQueryClient();
  const [tab, setTab] = useState<ListTab>(initialTab);
  const [selectedSlug, setSelectedSlug] = useState<string | null>(initialSelected);
  const [inviteOpen, setInviteOpen] = useState(false);
  const now = useNow({ serverNow, frozenNow: demo?.frozenNow });
  const labelZone = useLabelTimeZone(viewer.timeZone); // fix-r16 item 4: no #418 from the zone

  const list = useInfiniteQuery({
    ...tournamentListQuery(tab),
    initialData: !demo && page && tab === initialTab ? { pages: [page], pageParams: [undefined] } : undefined,
    placeholderData: keepPreviousData,
    enabled: !demo,
  });
  const mineQ = useQuery({ ...myTournamentsQuery(viewer.kind !== "signed_out" && !demo), initialData: mine ?? undefined });

  const demoState = demo?.state;
  const cards: TournamentCard[] = demo ? (demoState === "loading" || demoState === "error" || demoState === "empty" ? [] : demo.pages[tab].items) : listCards(list.data);
  const counts = demo
    ? demoState === "loading" || demoState === "error" || demoState === "empty"
      ? { live: 0, upcoming: 0, finished: 0 }
      : { live: demo.pages.live.items.length, upcoming: demo.pages.upcoming.items.length, finished: demo.pages.finished.items.length }
    : (list.data?.pages[0]?.counts ?? page?.counts);
  const rows = mergeMine(cards, (demo ? mine : mineQ.data)?.items, tab, now);
  const loading = demo ? demoState === "loading" : !list.data && list.isFetching;
  const failed = demo ? demoState === "error" : !list.data && list.isError;
  const dimmed = !demo && list.isPlaceholderData;
  const selIndex = Math.max(0, rows.findIndex((r) => r.card.slug === selectedSlug));
  const sel = rows[selIndex] ?? null;
  const selPhase = sel ? displayPhase(sel.card, now) : null;
  const viewerKind = demo && (demoState === "free" || demoState === "trial" || demoState === "signed_out") ? ({ free: "lapsed", trial: "trial_eligible", signed_out: "signed_out" } as const)[demoState] : viewer.kind;

  // The URL keeps the tab and the selection (CDL D8): replaceState, no RSC round trip.
  useEffect(() => {
    if (demo || typeof window === "undefined") return;
    const url = new URL(window.location.href);
    url.searchParams.set("tab", tab);
    if (sel) url.searchParams.set("t", sel.card.slug);
    else url.searchParams.delete("t");
    window.history.replaceState(window.history.state, "", `${url.pathname}?${url.searchParams.toString()}`);
  }, [tab, sel, demo]);

  // A visible row crossing a phase boundary: its pill re-derives at once; one refetch of the tab 3 s later.
  const boundary = nextBoundary(cards, now);
  useEffect(() => {
    if (demo || boundary === null) return;
    const wait = boundary - Date.now() + BOUNDARY_REFETCH_MS;
    if (wait > MAX_BOUNDARY_WAIT_MS) return;
    const t = setTimeout(() => void qc.invalidateQueries({ queryKey: qk.tournaments.list(tab) }), Math.max(0, wait));
    return () => clearTimeout(t);
  }, [boundary, tab, qc, demo]);

  // fix-r29: while a tab's page loads, the previous tab's rows stay on screen as placeholder data (`dimmed`), and none
  // of them belongs to the new tab: the view was sent at once with `count: 0` (Finished listed 11). Wait for the tab's
  // own data.
  useTournamentView(demo || loading || failed || dimmed ? null : tab, "tournaments_viewed", { tab, count: Math.min(1_000, rows.length), signed_in: viewer.kind !== "signed_out" });
  const select = (slug: string) => {
    if (slug === sel?.card.slug) return;
    setSelectedSlug(slug);
    const r = rows.find((x) => x.card.slug === slug);
    if (r && !demo) trackTournament("tournament_selected", { slug, phase: displayPhase(r.card, now) });
  };
  const pick = (i: number) => {
    const r = rows[Math.max(0, Math.min(rows.length - 1, i))];
    if (r) select(r.card.slug);
  };
  /** Enter (and a phone's second tap): the aside's CTA, gated like the aside renders it. */
  const open = () => {
    if (!sel || !selPhase) return;
    const cta = asideCta(sel.card, selPhase, sel.registered);
    const gated = cta.kind === "join" || ((cta.kind === "lobby" || cta.kind === "enter") && !sel.registered) ? gatedCta(viewerKind, sel.card.slug) : null;
    const name = gated ? (viewerKind === "signed_out" ? "join" : "renew") : CTA_EVENT[cta.kind];
    if (name && !demo) trackTournament("tournament_cta_clicked", { cta: name, phase: selPhase });
    router.push(gated?.href ?? cta.href);
  };
  useShortcutSection("tournaments-list", LIST_SHORTCUTS, !demo);
  // `?cancelled=<slug>` (a cancelled tournament's page, its results or its live room sent the viewer here): the same
  // toast the live `tournament:cancelled` event shows, under the same id, so a viewer who got the event sees it once
  // (verify-1 UI finding 7: a hard load of a cancelled tournament landed here with no explanation).
  // fix-r16 item 4 (P12 dev tester pass: the toast was gone before anyone read it): a notice on the page that stays
  // until dismissed. Read after hydration (the server HTML has none, so no mismatch); the live event's toast still shows.
  const [cancelledNotice, setCancelledNotice] = useState(false);
  useEffect(() => {
    if (demo) return;
    if (new URL(window.location.href).searchParams.get("cancelled")) setCancelledNotice(true);
  }, [demo]);
  const dismissCancelled = () => {
    setCancelledNotice(false);
    const url = new URL(window.location.href);
    url.searchParams.delete("cancelled");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  };

  // Where focus goes back when the paste dialog closes: the control that had it (the button, or the list for `I`).
  const pasteReturn = useRef<HTMLElement | null>(null);
  const openPaste = () => {
    const active = document.activeElement;
    pasteReturn.current = active instanceof HTMLElement && active !== document.body ? active : null;
    setInviteOpen(true);
    if (!demo) trackTournament("tournament_invite_paste_opened", {});
  };
  useScreenKeys({ i: openPaste }, !demo);

  const optionId = (slug: string) => `tn-opt-${slug}`;

  return (
    <div className="tn-page" data-rc-lock="" data-testid="tournaments-screen" data-state={failed ? "error" : loading ? "loading" : rows.length ? "default" : "empty"} data-tab={tab}>
      <div className="tn-wrap" data-notice={cancelledNotice ? "" : undefined}>
        <header className="tn-head">
          <div className="tn-head__tt">
            <span className="tn-lbl">{H.play}</span>
            <h1 className="tn-h1">{H.tournaments}</h1>
          </div>
          <Button variant="secondary" className="tn-desk" iconStart={<Link2 aria-hidden="true" />} aria-keyshortcuts="I" onClick={openPaste} data-testid="have-invite">
            {B.haveInvite}
          </Button>
          <IconButton className="tn-phone" label={B.joinWithInvite} icon={<Link2 />} onClick={openPaste} />
        </header>
        {cancelledNotice ? (
          <Banner tone="warn" onDismiss={dismissCancelled} dismissLabel="Dismiss" data-testid="tournaments-cancelled-notice">
            {C.cancelledNotice}
          </Banner>
        ) : null}
        <Tabs value={tab} onValueChange={(v) => setTab(v as ListTab)} className="tn-blk" style={{ gridTemplateRows: "auto minmax(0,1fr)", gap: 16 }}>
          <TabsList aria-label={H.tabsLabel} className="tn-tabs">
            {LIST_TABS.map((t) => (
              <TabsTrigger
                key={t}
                value={t}
                onPointerEnter={() => (!demo ? void qc.prefetchInfiniteQuery(tournamentListQuery(t)) : undefined)}
                onFocus={() => (!demo ? void qc.prefetchInfiniteQuery(tournamentListQuery(t)) : undefined)}
                data-testid={`tab-${t}`}
              >
                {TAB_LABEL[t]}{" "}
                <span className="tn-mono tn-soft" style={{ fontSize: "0.75rem" }}>
                  {counts ? counts[t] : ""}
                </span>
              </TabsTrigger>
            ))}
          </TabsList>
          <div className="tn-grid">
            <section className="tn-card tn-list tn-flex1" aria-label={H.listLabel}>
              <TabsContent value={tab} className="grid min-h-0" style={{ gridTemplateRows: "minmax(0,1fr)", opacity: dimmed ? 0.55 : 1 }}>
                {loading ? (
                  <GhostRows />
                ) : failed ? (
                  <div style={{ padding: 20 }}>
                    <Banner
                      tone="bad"
                      live="assertive"
                      action={
                        <Button variant="secondary" size="sm" onClick={() => void list.refetch()} data-testid="tournaments-retry">
                          {B.tryAgain}
                        </Button>
                      }
                    >
                      {C.listError}
                    </Banner>
                  </div>
                ) : rows.length === 0 ? (
                  <EmptyState
                    title={EMPTY_TAB[tab]}
                    body={EMPTY_TAB_BODY}
                    icon={<Trophy strokeWidth={1.5} aria-hidden="true" />}
                    ghostRows={0}
                    data-testid="tournaments-empty"
                  />
                ) : (
                  <div
                    role="listbox"
                    aria-label={H.listLabel}
                    aria-activedescendant={sel ? optionId(sel.card.slug) : undefined}
                    tabIndex={0}
                    className="tn-listbox rc-scroll"
                    data-rc-scroll=""
                    data-testid="tournaments-listbox"
                    onKeyDown={(e) => {
                      if (e.key === "ArrowDown") pick(selIndex + 1);
                      else if (e.key === "ArrowUp") pick(selIndex - 1);
                      else if (e.key === "Home") pick(0);
                      else if (e.key === "End") pick(rows.length - 1);
                      else if (e.key === "Enter") open();
                      else return;
                      e.preventDefault();
                    }}
                  >
                    {rows.map((r) => (
                      <TournamentRow
                        key={r.card.slug}
                        id={optionId(r.card.slug)}
                        card={r.card}
                        phase={displayPhase(r.card, now)}
                        registered={r.registered}
                        selected={sel?.card.slug === r.card.slug}
                        when={whenLabel({ ...r.card, phase: displayPhase(r.card, now) }, now, labelZone)}
                        onSelect={() => {
                          // Phones: the first tap selects, the second opens.
                          if (sel?.card.slug === r.card.slug && window.matchMedia("(pointer: coarse)").matches) open();
                          else select(r.card.slug);
                        }}
                      />
                    ))}
                    {!demo && list.hasNextPage ? (
                      <div style={{ padding: 12, display: "flex", justifyContent: "center" }}>
                        <Button variant="text" loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
                          {B.showMore}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                )}
              </TabsContent>
            </section>
            {loading || failed || rows.length === 0 ? (
              <TournamentAside card={null} phase={null} registered={false} viewer={viewerKind} when="" topGameRef={null} />
            ) : (
              <TournamentAside
                card={sel?.card ?? null}
                phase={selPhase}
                registered={sel?.registered ?? false}
                viewer={viewerKind}
                when={sel ? whenLabel({ ...sel.card, phase: selPhase ?? sel.card.phase }, now, labelZone) : ""}
                topGameRef={null}
                onWarm={(slug) => {
                  void qc.prefetchQuery(tournamentDetailQuery(slug, false));
                  router.prefetch(`/t/${slug}`);
                }}
              />
            )}
          </div>
        </Tabs>
      </div>
      <InvitePasteDialog
        open={inviteOpen}
        onOpenChange={setInviteOpen}
        returnFocusTo={() => pasteReturn.current ?? document.querySelector<HTMLElement>('[data-testid="have-invite"]')}
      />
    </div>
  );
}
