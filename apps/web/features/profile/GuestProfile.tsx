"use client";

// The logged-out profile (phase-10 plan §4.3; DR/V4ProfileOtherGuest `public | private`): marketing chrome (the
// (marketing) layout), no app shell, no socket, no presence. Header actions [Sign In] [Start coaching]; the h2h slot is
// the trial card; tabs read the public routes (PLY-2…5, the same bodies signed-in viewers get); game rows send a guest
// to sign in. `private` renders the lock card with [Start 7-day free trial] (`redirect_url=/@u`).
import "./profile.css";
import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import type { PlayerPublic, Pool } from "@repo/contracts/http/players";
import { LearnQueryProvider } from "@/components/learn/LearnQueryProvider";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { PlayerGamesFilter } from "@/lib/api/keys/account";
import { COPY } from "./copy";
import { MilestonesPanel } from "./MilestonesPanel";
import { PROFILE_TABS, profileSearch, tabOf, type ProfileTab } from "./model";
import { OverviewPanel } from "./OverviewPanel";
import { ProfileHeader } from "./ProfileHeader";
import { PrivateCard } from "./PrivateCard";
import { StatsPanel } from "./StatsPanel";
import { trackProfile } from "./telemetry";

const GamesPanel = dynamic(() => import("./GamesPanel"), { ssr: false, loading: () => <div className="h-40 animate-rc-shimmer bg-cb-fill" aria-hidden /> });

const NO_PRESENCE = { online: false, activity: null } as const;

export function GuestProfile({ body }: { body: PlayerPublic }) {
  return (
    <LearnQueryProvider>
      <GuestProfileBody body={body} />
    </LearnQueryProvider>
  );
}

function GuestProfileBody({ body }: { body: PlayerPublic }) {
  const [tab, setTab] = useState<ProfileTab>("overview");
  const shownTab = useRef<ProfileTab>("overview");
  const [pool, setPool] = useState<Pool>(body.overview?.defaultPool ?? "blitz");
  const [filter, setFilter] = useState<PlayerGamesFilter>({});
  const write = (next: Parameters<typeof profileSearch>[1]) => {
    const qs = profileSearch(new URLSearchParams(window.location.search), next);
    window.history.replaceState(null, "", `${window.location.pathname}${qs}`);
  };
  const limited = body.access === "limited";
  // The page is ISR (no searchParams on the server): the address's `?tab=` is applied after hydration, so a shared
  // `/@u?tab=stats` opens Stats for a guest too (verify-2 UI N4; §4.1 `?tab=` is the tab's address).
  useEffect(() => {
    const fromUrl = tabOf(Object.fromEntries(new URLSearchParams(window.location.search)));
    if (fromUrl !== shownTab.current && !limited) {
      shownTab.current = fromUrl;
      setTab(fromUrl);
    }
    trackProfile("profile_viewed", { mode: "guest", tab: limited ? "overview" : fromUrl, online: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one view per player
  }, [body.player.ref]);
  return (
    <div className="pf-root" data-rc-lock="" data-testid="profile" data-mode="guest" data-access={body.access}>
      <ProfileHeader body={body} mode="guest" viewer={null} presence={NO_PRESENCE} onCopyLink={() => undefined} />
      {limited ? (
        <div className="pf-panel">
          <PrivateCard name={body.player.displayName} username={body.player.username} canChallenge={false} guest />
        </div>
      ) : (
        <Tabs
          value={tab}
          onValueChange={(t) => {
            const next = (PROFILE_TABS as readonly string[]).includes(t) ? (t as ProfileTab) : "overview";
            if (next !== shownTab.current) trackProfile("profile_tab_changed", { tab: next, mode: "guest" });
            shownTab.current = next;
            setTab(next);
            write({ tab: next });
          }}
          className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)]"
        >
          <TabsList fit="auto" aria-label="Profile sections">
            {PROFILE_TABS.map((t) => (
              <TabsTrigger key={t} value={t} data-testid={`profile-tab-${t}`}>
                {COPY.tabs[t]}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value="overview" className="pf-panel pt-4">
            <OverviewPanel
              body={body}
              mode="guest"
              viewer={null}
              pool={pool}
              onPool={(p) => {
                setPool(p);
                write({ pool: p });
              }}
              onGamesTab={() => setTab("games")}
              onMilestonesTab={() => setTab("milestones")}
            />
          </TabsContent>
          <TabsContent value="games" className="pf-panel pf-panel-fill pt-4">
            <GamesPanel
              username={body.player.username}
              mode="guest"
              ownArchive={false}
              bulk={false}
              filter={filter}
              onFilter={(f) => {
                setFilter(f);
                write({ filter: f });
              }}
            />
          </TabsContent>
          <TabsContent value="stats" className="pf-panel pt-4">
            <StatsPanel username={body.player.username} own={false} pool={pool} onPool={setPool} />
          </TabsContent>
          <TabsContent value="milestones" className="pf-panel pt-4">
            <MilestonesPanel username={body.player.username} own={false} />
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}
