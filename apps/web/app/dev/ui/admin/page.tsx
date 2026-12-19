// `/dev/ui/admin?screen=dashboard|positions|legends|reports&state=<enum>` (phase-12 plan §4.16; boards V4Admin
// `default | forbidden`, V4AdminPositions `default | loading | fen_invalid | saving | error`, V4AdminLegends
// `default | loading | saving | error`; reports `default | empty`; V4AdminTournaments `default | empty`, P12-G2). The real admin components with fixture data
// (features/admin/fixtures.ts) and no network, for the design comparison and the states real data reaches only briefly
// (`saving`, `error`); `screen=create&state=default|validation` is V4AdminTournamentCreate (the form with no request
// until Create passes the client checks). Fails closed outside dev/test (app/dev/layout.tsx). P12-C2 registers the probe path.
import type { Metadata } from "next";
import { DashboardScreen } from "@/features/admin/DashboardScreen";
import { AdminForbidden } from "@/features/admin/components/AdminForbidden";
import { AdminPageHeader, AdminShell } from "@/features/admin/components/AdminNav";
import { AdminDemoLists } from "@/features/admin/AdminDemoLists";
import { AdminTournamentsTable } from "@/features/admin/components/AdminTournamentsTable";
import { TournamentForm } from "@/features/admin/components/TournamentForm";
import { defaultFormState } from "@/features/admin/components/tournament-model";
import { ADMIN_DEMO_STATES, DEMO_ACTIVITY, DEMO_HEALTH, DEMO_METRICS, DEMO_TOURNAMENTS, DEMO_TOURNAMENTS_NOW } from "@/features/admin/fixtures";

export const metadata: Metadata = { title: "Admin Demos", robots: { index: false, follow: false } };

type Screen = keyof typeof ADMIN_DEMO_STATES;
/** TOURNAMENT_MAX_PLAYERS' default (D12-18), fixed for the demo. */
const DEMO_CAP = 64;

export default async function AdminDemoPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const screen: Screen = (Object.keys(ADMIN_DEMO_STATES) as Screen[]).includes(sp.screen as Screen) ? (sp.screen as Screen) : "dashboard";
  const states: readonly string[] = ADMIN_DEMO_STATES[screen];
  const state = typeof sp.state === "string" && states.includes(sp.state) ? sp.state : "default";
  return (
    <div data-demo-screen={screen} data-demo-state={state}>
      <AdminShell>
        {screen === "dashboard" && state === "forbidden" ? (
          <>
            <AdminPageHeader title="Dashboard" />
            <AdminForbidden username="knightowl_88" />
          </>
        ) : screen === "dashboard" ? (
          <DashboardScreen metrics={DEMO_METRICS} activity={{ items: DEMO_ACTIVITY, nextCursor: null }} timeZone="UTC" demo={{ health: DEMO_HEALTH }} />
        ) : screen === "create" ? (
          <TournamentForm
            mode="create"
            initial={
              state === "validation"
                ? { ...defaultFormState(DEMO_TOURNAMENTS_NOW, "UTC", DEMO_CAP), name: "", start: "", maxPlayers: "", positions: [] }
                : defaultFormState(DEMO_TOURNAMENTS_NOW, "UTC", DEMO_CAP)
            }
            timeZone="UTC"
            cap={DEMO_CAP}
            nowMs={DEMO_TOURNAMENTS_NOW}
          />
        ) : screen === "tournaments" ? (
          <AdminTournamentsTable
            demo
            initialPage={{ items: state === "empty" ? [] : DEMO_TOURNAMENTS, nextCursor: null, total: state === "empty" ? 0 : DEMO_TOURNAMENTS.length }}
            initialFilters={{}}
            timeZone="UTC"
            nowMs={DEMO_TOURNAMENTS_NOW}
          />
        ) : (
          <AdminDemoLists screen={screen} state={state} />
        )}
      </AdminShell>
    </div>
  );
}
