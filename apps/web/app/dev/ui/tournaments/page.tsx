import type { Metadata } from "next";
import Link from "next/link";
import { ViewportStage } from "@/components/layout/ViewportStage";
import { AppShellView } from "@/components/shell/AppShellView";
import { IDLE, MATCHED_NAV_MS, type ArenaEntry } from "@/features/tournaments/arenaStore";
import { ARENA_VIEW_STATES, JOIN_VIEW_STATES, LIST_VIEW_STATES, LOBBY_VIEW_STATES, RESULTS_VIEW_STATES, type ListTab } from "@/features/tournaments/derive";
import { TOURNAMENT_DEMO_SCREENS, type Screen } from "./screens";
import {
  DEMO_CARDS,
  DEMO_COUNTS,
  DEMO_MINE,
  DEMO_NOW,
  DEMO_TZ,
  demoFinalStandings,
  demoInvite,
  demoList,
  demoMe,
  demoMyResults,
  demoParticipants,
  demoResults,
  demoStandings,
  demoTopBoard,
  fixturePerson,
  fixtureRef,
  JUST_JOINED,
  snapshotFixture,
} from "@/features/tournaments/fixtures";
import type { ListPage } from "@/features/tournaments/queries";
import { JoinScreen } from "@/features/tournaments/screens/JoinScreen";
import { LiveArenaScreen } from "@/features/tournaments/screens/LiveArenaScreen";
import { LobbyScreen } from "@/features/tournaments/screens/LobbyScreen";
import { ResultsScreen } from "@/features/tournaments/screens/ResultsScreen";
import { TournamentsScreen } from "@/features/tournaments/screens/TournamentsScreen";
import type { TournamentViewer } from "@/features/tournaments/screens/types";
import { GalleryFrame } from "../_components/Specimen";
import { stageUser } from "../stage/demo-data";

export const metadata: Metadata = { title: "Tournament Demos", robots: { index: false, follow: false } };

type SearchParams = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);


const viewer: TournamentViewer = { kind: "member", ref: fixtureRef("knightowl_88"), timeZone: DEMO_TZ };
const MIN = 60_000;

function listPages(): Record<ListTab, ListPage> {
  const page = (tab: ListTab): ListPage => ({ counts: DEMO_COUNTS, items: demoList(tab), nextCursor: null });
  return { live: page("live"), upcoming: page("upcoming"), finished: page("finished") };
}

function ListDemo({ state, tab }: { state: string; tab: ListTab }) {
  const pages = listPages();
  return (
    <TournamentsScreen
      tab={tab}
      selected={tab === "upcoming" ? DEMO_CARDS.fischer.slug : null}
      page={pages[tab]}
      mine={state === "signed_out" ? null : DEMO_MINE}
      viewer={viewer}
      serverNow={DEMO_NOW}
      demo={{ state: state as (typeof LIST_VIEW_STATES)[number], frozenNow: DEMO_NOW, pages }}
    />
  );
}

function JoinDemo({ state }: { state: string }) {
  const invite =
    state === "starting_soon" || state === "joining" || state === "joined"
      ? demoInvite({ joinState: state === "starting_soon" ? "starting_soon" : "open", startsInMs: state === "starting_soon" ? 4 * MIN + 12_000 : undefined, players: state === "joined" ? 19 : undefined })
      : state === "full"
        ? demoInvite({ joinState: "full", players: 32 })
        : state === "closed"
          ? demoInvite({ joinState: "closed" })
          : state === "late_entry"
            ? demoInvite({ joinState: "late_entry" })
            : demoInvite();
  return (
    <JoinScreen
      slug={DEMO_CARDS.fischer.slug}
      code="7Q2KX9MD"
      tag={null}
      invite={invite}
      me={state === "joined" ? demoMe("participant", "lobby") : null}
      viewer={viewer}
      autojoin={false}
      demo={{ state: state as (typeof JOIN_VIEW_STATES)[number], frozenNow: DEMO_NOW }}
    />
  );
}

function LobbyDemo({ state }: { state: string }) {
  const s = state === "upcoming" || state === "delayed" ? "joined" : (state as (typeof LOBBY_VIEW_STATES)[number]);
  const upcoming = state === "upcoming";
  const snapshot = snapshotFixture(upcoming ? "upcoming" : "lobby");
  if (upcoming) {
    const startsAt = Date.UTC(2026, 10, 1, 20, 0);
    snapshot.tournament = { ...snapshot.tournament, phase: "upcoming", startsAt: new Date(startsAt).toISOString(), lobbyOpensAt: new Date(startsAt - 60 * MIN).toISOString() };
  }
  const me = s === "not_joined" ? demoMe("not_participant", "lobby") : demoMe(s === "host" ? "host" : "participant", "lobby");
  const withMe = s !== "not_joined";
  const participants = demoParticipants({ withMe });
  const justJoined = s === "started" || upcoming ? {} : { [fixtureRef(JUST_JOINED[0])]: DEMO_NOW - 2_000 };
  return (
    <LobbyScreen
      snapshot={snapshot}
      me={me}
      participants={{ rows: participants, nextCursor: null }}
      viewer={viewer}
      demo={{ state: s, frozenNow: DEMO_NOW, justJoined, delayedTo: state === "delayed" ? Date.parse(snapshot.tournament.startsAt) + 10 * MIN : null }}
    />
  );
}

function arenaEntry(state: string): ArenaEntry {
  switch (state) {
    case "searching":
    case "offline":
      return { ...IDLE, state: "searching", since: DEMO_NOW - 7_000 };
    case "matched":
      return { ...IDLE, state: "matched", gameRef: fixtureRef("game-martin-k"), color: "w", opponent: fixturePerson("martin_k", 1212), positionLabel: DEMO_CARDS.opera.source.label, autoNavAt: DEMO_NOW + MATCHED_NAV_MS };
    case "in_game":
      return { ...IDLE, state: "in_game", gameRef: fixtureRef("game-opposite-sq"), color: "b", opponent: fixturePerson("opposite_sq", 1198) };
    case "banner_moved":
      return { ...IDLE, banner: "moved" };
    default:
      return IDLE;
  }
}

function LiveDemo({ state, view }: { state: string; view: "standings" | "board" }) {
  const snapshot = snapshotFixture(state === "closed" ? "finishing" : "live");
  const endsAt = Date.parse(snapshot.tournament.endsAt!);
  const frozenNow = state === "ending_soon" ? endsAt - 104_000 : state === "closed" ? endsAt + 30_000 : DEMO_NOW;
  const notParticipant = state === "not_participant";
  const me = notParticipant ? demoMe("not_participant") : demoMe(state === "in_game" ? "in_game" : "participant");
  const rows = demoStandings(state === "stress" ? 230 : 24);
  const arenaState = (ARENA_VIEW_STATES as readonly string[]).includes(state) ? (state as (typeof ARENA_VIEW_STATES)[number]) : state === "offline" ? "searching" : "idle";
  return (
    <LiveArenaScreen
      snapshot={{ ...snapshot, tournament: { ...snapshot.tournament, players: rows.length } }}
      me={me}
      standings={{ version: 117, total: rows.length, rows, nextAfter: null }}
      viewer={viewer}
      view={view}
      demo={{
        state: arenaState,
        frozenNow,
        entry: arenaEntry(state),
        live: { topBoard: demoTopBoard(), topBoardKnown: true, liveCount: 9 },
        offline: state === "offline",
        maintenance: state === "maintenance",
      }}
    />
  );
}

function ResultsDemo({ state }: { state: string }) {
  const results = demoResults();
  const me = state === "watcher" ? null : demoMyResults(state === "no_games" ? "no_games" : state === "pending" ? "pending" : "default");
  const r = state === "no_games" ? { ...results, standings: demoFinalStandings() } : results;
  return <ResultsScreen results={r} me={me} viewer={viewer} demo={{ state: state === "pending" ? "default" : (state as (typeof RESULTS_VIEW_STATES)[number]) }} />;
}

/**
 * `/dev/ui/tournaments` (phase-12 plan §4.16): each P12 player screen in each board state, on the typed fixtures of
 * features/tournaments/fixtures.ts, with a frozen clock and no network. Fails closed outside dev/test
 * (app/dev/layout.tsx). Params:
 *   screen=list|join|lobby|live|results   state=<the screen's enum, see the index>   (no screen: the index)
 *   tab=live|upcoming|finished (list)     view=standings|board (live, phones)
 *   chrome=none   no app shell            device=…   accepted for the device suite; the viewport decides the layout
 */
export default async function TournamentsDemoPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const p = await searchParams;
  const screen = one(p.screen) as Screen | undefined;
  if (!screen || !(screen in TOURNAMENT_DEMO_SCREENS)) return <DemoIndex />;
  const states = TOURNAMENT_DEMO_SCREENS[screen] as readonly string[];
  const raw = one(p.state);
  const state = raw && states.includes(raw) ? raw : states[0]!;
  const tabRaw = one(p.tab);
  const tab: ListTab = tabRaw === "live" || tabRaw === "finished" ? tabRaw : "upcoming";
  const view = one(p.view) === "board" ? "board" : "standings";
  const key = `${screen}-${state}-${tab}-${view}`;
  const body =
    screen === "list" ? (
      <ListDemo key={key} state={state} tab={tab} />
    ) : screen === "join" ? (
      <JoinDemo key={key} state={state} />
    ) : screen === "lobby" ? (
      <LobbyDemo key={key} state={state} />
    ) : screen === "live" ? (
      <LiveDemo key={key} state={state} view={view} />
    ) : (
      <ResultsDemo key={key} state={state} />
    );
  if (one(p.chrome) === "none") return <ViewportStage>{body}</ViewportStage>;
  return (
    <AppShellView user={stageUser({ payment: false, stress: false })} demo currentKey="play">
      {body}
    </AppShellView>
  );
}

function DemoIndex() {
  return (
    <GalleryFrame title="Tournament Demos">
      <p className="mb-4 text-body text-cb-text-soft">
        The P12 player screens (phase-12 plan §4.1-4.8) in every board state, on the typed fixtures, with a frozen clock.
      </p>
      <div className="flex flex-col gap-4" data-testid="tournament-demo-index">
        {(Object.keys(TOURNAMENT_DEMO_SCREENS) as Screen[]).map((s) => (
          <section key={s}>
            <h2 className="font-mono text-label uppercase">{s}</h2>
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-1">
              {TOURNAMENT_DEMO_SCREENS[s].map((st) => (
                <li key={st}>
                  <Link className="inline-flex min-h-11 items-center font-mono text-label underline" href={`/dev/ui/tournaments?screen=${s}&state=${st}`} prefetch={false}>
                    {st}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </GalleryFrame>
  );
}
