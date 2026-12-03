"use client";

// `/@{username}` signed in (phase-10 plan §4.1-§4.2, §5.2): own, other, private and online modes in one screen.
//
// - Data: another player's public body is `qk.players.public(u)` and the per-viewer bits `qk.players.viewer(u)`, both
//   seeded by the RSC; the own page's body comes from the RSC (all sources) and refreshes the route when
//   `profile:updated` arrives. Tabs read their own keys on first activation (prefetched on hover/focus).
// - Tabs: `?tab=` through history.replaceState (no RSC round trip); pools `?pool=`; Games filters in the URL.
// - Presence: `usePresence` with PLY-7's ticket (no ticket → never watched). Block/Unblock optimistic with an Undo
//   toast; Report opens the dynamic dialog. Realtime: `profile:updated`, `blocks:changed`.
// - One viewport: the root carries `data-rc-lock`; only the tab panel scrolls.
import "./profile.css";
import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { GameRowDTO } from "@repo/contracts/http/games";
import type { MilestonesData, PlayerPublic, PlayerStatsDTO, PlayerViewer, Pool } from "@repo/contracts/http/players";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { notify } from "@/components/ui/toast";
import { api } from "@/lib/api/client";
import { qk } from "@/lib/api/keys";
import type { PlayerGamesFilter } from "@/lib/api/keys/account";
import { useBlocksEvents } from "@/lib/realtime/handlers/blocks";
import { getRealtime, onRealtimeBooted, type RealtimeConnection } from "@/lib/realtime/connection";
import { PROFILE_EVENT, profileUpdatedFields, useProfileEvents } from "@/lib/realtime/handlers/profile";
import { COPY } from "./copy";
import { blockRequest, milestonesQuery, playerPublicQuery, playerViewerQuery, statsQuery, unblockRequest } from "./data";
import { MilestonesPanel } from "./MilestonesPanel";
import { profileLink, profileSearch, PROFILE_TABS, type ProfileMode, type ProfileTab } from "./model";
import { OverviewPanel } from "./OverviewPanel";
import { PrivateCard } from "./PrivateCard";
import { ProfileHeader } from "./ProfileHeader";
import { StatsPanel } from "./StatsPanel";
import { trackProfile } from "./telemetry";
import { usePresence, type PresenceView } from "./usePresence";

const GamesPanel = dynamic(() => import("./GamesPanel"), { ssr: false, loading: () => <div className="h-40 animate-rc-shimmer bg-cb-fill" aria-hidden /> });
const ReportDialog = dynamic(() => import("./ReportDialog"), { ssr: false });

export type ProfileDemo = {
  presence?: PresenceView;
  games?: GameRowDTO[];
  stats?: PlayerStatsDTO;
  milestones?: MilestonesData;
};

export type ProfileScreenProps = {
  mode: Exclude<ProfileMode, "guest">;
  username: string;
  /** The own page's body (RSC, all sources); another player's comes from the seeded query. */
  ownBody?: PlayerPublic;
  /** Seeds for another player (also used by the demo route). */
  publicBody?: PlayerPublic;
  viewer?: PlayerViewer | null;
  initialTab: ProfileTab;
  initialPool: Pool;
  initialFilter: PlayerGamesFilter;
  /** Own page: G1 is readable (member or lapsed reader). */
  ownArchive: boolean;
  /** The viewer is an entitled member (bulk review, presence). */
  member: boolean;
  /** `/dev/ui/account/profile`: fixed data, no requests, no socket. */
  demo?: ProfileDemo;
};

export function ProfileScreen(props: ProfileScreenProps) {
  const { mode, username, demo } = props;
  const router = useRouter();
  const qc = useQueryClient();
  const own = mode === "own";

  const pub = useQuery({ ...playerPublicQuery(username), enabled: !own && !demo, ...(props.publicBody ? { initialData: props.publicBody } : {}) });
  const viewerQ = useQuery({ ...playerViewerQuery(username, !own && !demo), ...(props.viewer ? { initialData: props.viewer } : {}) });
  // Own page: the header fields as ME-6a last answered them after a `profile:updated` from another tab or device. The
  // route refresh brings the same values, but a refresh streamed while the page was still settling was sometimes not
  // applied (verify-2 M6: the other tab kept the removed avatar), so the header never depends on it alone.
  const [ownHeader, setOwnHeader] = useState<OwnHeader | null>(null);
  const body = own ? withOwnHeader(props.ownBody!, ownHeader) : (pub.data ?? props.publicBody!);
  const viewer = own ? null : (demo ? (props.viewer ?? null) : (viewerQ.data ?? props.viewer ?? null));
  const access = !own && viewer ? viewer.access : body.access;

  useProfileEvents(own ? username : null, !demo);
  useBlocksEvents(!own && !demo);
  // The own page's body is the RSC's: a change made elsewhere re-renders the route once.
  useProfileRefresh(own && !demo, () => {
    router.refresh();
    void api("/api/me/profile")
      .then((res) => {
        const d = res.data as unknown as OwnHeader;
        setOwnHeader({ displayName: d.displayName, avatarUrl: d.avatarUrl, bio: d.bio, countryCode: d.countryCode, visibility: d.visibility });
      })
      .catch(() => undefined);
  });
  // §4.1 / §5.4: the bulk review's "Queued" rows and the Stats tab follow the analyses as they land.
  useOwnAnalysisLive(own && !demo, username);

  const livePresence = usePresence(demo ? null : body.player.ref, demo ? null : (viewer?.presenceTicket ?? null), () => void viewerQ.refetch());
  const presence = demo?.presence ?? livePresence;

  const [tab, setTab] = useState<ProfileTab>(props.initialTab);
  const shownTab = useRef<ProfileTab>(props.initialTab);
  const [pool, setPool] = useState<Pool>(props.initialPool);
  // §10.1 `profile_viewed`, once per mounted player (the demo route sends nothing: trackProfile skips /dev).
  const viewedMode = !own && access === "limited" ? "private" : mode;
  const shownOnline = presence.online;
  useEffect(() => {
    trackProfile("profile_viewed", { mode: viewedMode, tab: props.initialTab, online: shownOnline });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one view per player, not per presence or tab change
  }, [username, viewedMode]);
  const [filter, setFilter] = useState<PlayerGamesFilter>(props.initialFilter);
  const writeUrl = (next: Parameters<typeof profileSearch>[1]) => {
    const qs = profileSearch(new URLSearchParams(window.location.search), next);
    window.history.replaceState(null, "", `${window.location.pathname}${qs}`);
  };
  const pickTab = (t: string) => {
    const next = (PROFILE_TABS as readonly string[]).includes(t) ? (t as ProfileTab) : "overview";
    // Radix activates a tab on mousedown and again on focus within one gesture: report each change once.
    if (next !== shownTab.current) trackProfile("profile_tab_changed", { tab: next, mode: viewedMode });
    shownTab.current = next;
    setTab(next);
    writeUrl({ tab: next });
  };
  const pickPool = (p: Pool) => {
    if (p !== pool) trackProfile("profile_rating_pool_changed", { pool: p });
    setPool(p);
    writeUrl({ pool: p });
  };
  const applyFilter = (f: PlayerGamesFilter) => {
    setFilter(f);
    writeUrl({ filter: f });
  };
  const prefetch = (t: ProfileTab) => {
    if (demo) return;
    if (t === "stats") void qc.prefetchQuery(statsQuery(username, pool, own));
    if (t === "milestones") void qc.prefetchQuery(milestonesQuery(username, own));
  };

  const copyLink = () => {
    void navigator.clipboard?.writeText(profileLink(body.player.username)).then(
      () => {
        trackProfile("profile_link_copied", {});
        notify.success(COPY.linkCopied);
      },
      () => undefined,
    );
  };

  const [reportOpen, setReportOpen] = useState(false);
  const toggleBlock = async () => {
    if (!viewer || demo) return;
    const key = qk.players.viewer(username);
    const before = qc.getQueryData<PlayerViewer>(key) ?? viewer;
    const blocking = !before.blocked;
    qc.setQueryData<PlayerViewer>(key, { ...before, blocked: blocking, canChallenge: blocking ? false : before.canChallenge });
    try {
      if (blocking) await blockRequest(body.player.username);
      else await unblockRequest(body.player.username);
      trackProfile(blocking ? "player_blocked" : "player_unblocked", {});
      if (blocking) {
        notify.undo(COPY.blocked(body.player.displayName), {
          onUndo: () => {
            void unblockRequest(body.player.username).then(() => qc.invalidateQueries({ queryKey: key }));
          },
        });
      } else {
        notify.success(COPY.unblocked(body.player.displayName));
      }
    } catch {
      qc.setQueryData(key, before);
      notify.error(COPY.blockFailed);
    } finally {
      void qc.invalidateQueries({ queryKey: key });
    }
  };

  const limited = access === "limited";
  return (
    <div className="pf-root" data-rc-lock="" data-testid="profile" data-mode={mode} data-access={access}>
      <ProfileHeader
        body={body}
        mode={mode}
        viewer={viewer}
        presence={presence}
        onCopyLink={copyLink}
        onToggleBlock={() => void toggleBlock()}
        onReport={() => setReportOpen(true)}
      />
      {limited ? (
        <div className="pf-panel">
          <PrivateCard name={body.player.displayName} username={body.player.username} canChallenge={Boolean(viewer?.canChallenge)} />
        </div>
      ) : (
        <Tabs value={tab} onValueChange={pickTab} className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)]">
          <TabsList fit="auto" aria-label="Profile sections">
            {PROFILE_TABS.map((t) => (
              <TabsTrigger key={t} value={t} onPointerEnter={() => prefetch(t)} onFocus={() => prefetch(t)} data-testid={`profile-tab-${t}`}>
                {COPY.tabs[t]}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value="overview" className="pf-panel pt-4" data-rc-scroll="">
            <OverviewPanel
              body={body}
              mode={mode}
              viewer={viewer}
              pool={pool}
              onPool={pickPool}
              onGamesTab={() => pickTab("games")}
              onMilestonesTab={() => pickTab("milestones")}
              static={Boolean(demo)}
            />
          </TabsContent>
          <TabsContent value="games" className="pf-panel pf-panel-fill pt-4">
            <GamesPanel
              username={body.player.username}
              mode={mode}
              ownArchive={props.ownArchive}
              bulk={own && props.member}
              filter={filter}
              onFilter={applyFilter}
              {...(demo?.games ? { demoRows: demo.games } : {})}
            />
          </TabsContent>
          <TabsContent value="stats" className="pf-panel pt-4" data-rc-scroll="">
            <StatsPanel username={body.player.username} own={own} pool={pool} onPool={pickPool} {...(demo?.stats ? { demo: demo.stats } : {})} />
          </TabsContent>
          <TabsContent value="milestones" className="pf-panel pt-4" data-rc-scroll="">
            <MilestonesPanel username={body.player.username} own={own} {...(demo?.milestones ? { demo: demo.milestones } : {})} />
          </TabsContent>
        </Tabs>
      )}
      {mode === "other" && reportOpen ? (
        <ReportDialog
          open={reportOpen}
          onOpenChange={setReportOpen}
          name={body.player.displayName}
          userRef={body.player.ref}
          games={viewer?.h2h?.recent ?? []}
        />
      ) : null}
    </div>
  );
}

/** The header fields of ME-6a (`GET /api/me/profile`) the own page overlays on its RSC body. */
type OwnHeader = { displayName: string; avatarUrl: string | null; bio: string | null; countryCode: string | null; visibility: "public" | "private" };

function withOwnHeader(body: PlayerPublic, h: OwnHeader | null): PlayerPublic {
  if (!h) return body;
  return { ...body, player: { ...body.player, displayName: h.displayName, avatarUrl: h.avatarUrl, bio: h.bio, countryCode: h.countryCode, visibility: h.visibility } };
}

/** The least time between two refreshes of the own Games and Stats queries while analyses land (a bulk review). */
export const OWN_ANALYSIS_REFRESH_MS = 3_000;

/**
 * Subscribes `attach` to the tab's realtime connection: now when it exists, or when <RealtimeBoot/> creates it (the
 * page's effects run before the layout's, so on a first load the connection is booted after this effect ran: the
 * subscription used to be missing until some re-render, and an event landing before that was lost; verify-2 M6).
 */
function useRealtimeAttach(enabled: boolean, attach: (rt: RealtimeConnection) => () => void): void {
  const attachRef = useRef(attach);
  attachRef.current = attach;
  useEffect(() => {
    if (!enabled) return;
    let detach: (() => void) | null = null;
    const start = (rt: RealtimeConnection | null) => {
      if (!rt || detach) return;
      detach = attachRef.current(rt);
    };
    start(getRealtime());
    const offBoot = onRealtimeBooted(start);
    return () => {
      offBoot();
      detach?.();
    };
  }, [enabled]);
}

/**
 * Own page (phase-10 plan §4.1 "bulk review sent", §5.4 `analysis:done` / `analysis:batch`; verify-2 M3): each analysis
 * that lands on the member's user socket refreshes the Games tab's rows (Queued → their badge) and the Stats tab's
 * pending count, throttled to one refresh per OWN_ANALYSIS_REFRESH_MS. Only the active queries refetch.
 */
function useOwnAnalysisLive(enabled: boolean, username: string): void {
  const qc = useQueryClient();
  useRealtimeAttach(enabled, (rt) => {
    const release = rt.acquire("user");
    let last = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const refresh = () => {
      const wait = last + OWN_ANALYSIS_REFRESH_MS - Date.now();
      if (wait > 0) {
        timer ??= setTimeout(() => {
          timer = null;
          refresh();
        }, wait);
        return;
      }
      last = Date.now();
      void qc.invalidateQueries({ queryKey: [...qk.players.public(username), "games"], refetchType: "active" });
      void qc.invalidateQueries({ queryKey: [...qk.mine.all(), "stats"], refetchType: "active" });
    };
    const offs = (["analysis:done", "analysis:batch"] as const).map((name) => rt.on<unknown>(name, () => refresh()));
    return () => {
      for (const off of offs) off();
      if (timer) clearTimeout(timer);
      release();
    };
  });
}

/**
 * Re-renders the route when the member's own profile changes elsewhere (`profile:updated`), and after a reconnect
 * that missed frames. Subscribed once per mount (the callback is read through a ref, so a re-render never drops and
 * re-takes the socket hold), from the moment the connection exists.
 */
function useProfileRefresh(enabled: boolean, refresh: () => void): void {
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  useRealtimeAttach(enabled, (rt) => {
    const release = rt.acquire("user");
    const off = rt.on<unknown>(PROFILE_EVENT, (frame) => {
      if (profileUpdatedFields(frame)) refreshRef.current();
    });
    const offHello = rt.onHello((_hello, resync) => {
      if (resync) refreshRef.current();
    });
    return () => {
      off();
      offHello();
      release();
    };
  });
}
