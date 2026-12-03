import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { GalleryFrame } from "../../_components/Specimen";
import { accountScreen, type AccountScreenDemo } from "../screens";

export const metadata: Metadata = { title: "Account Demo", robots: { index: false, follow: false } };

type SearchParams = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * `/dev/ui/account/[screen]?state=…` (phase-10 plan §4.0 "Demo routes", §13 WP0 task 0.7): one account-area screen
 * in one design state on a fixture DTO, for the board states real data can't reach on demand (each spec that uses it
 * records the reason). Fails closed outside dev/test (app/dev/layout.tsx; prod-guard.spec.ts proves the 404). Params:
 *   state=<state>   one of the screen's states (no state: the index of this screen)
 *   stress=1        the longest copy (the 150 % checks)
 * Screens: ../screens/index.ts; until its package builds a screen it renders WP0's "not built yet" placeholder.
 */
export default async function AccountDemoPage({
  params,
  searchParams,
}: {
  params: Promise<{ screen: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { screen } = await params;
  const demo = accountScreen(screen);
  if (!demo) notFound();
  const sp = await searchParams;
  // §12.9 item 6: the weekly digest's "send now" for the signed-in tester (`/dev/ui/account/notify?send=weekly`): a
  // confirm page whose button POSTs the server action; the GET itself queues nothing (verify-2 N2).
  if (screen === "notify" && one(sp.send) === "weekly") return <WeeklySendNow job={one(sp.job)} />;
  const state = one(sp.state);
  if (!state || !demo.states.includes(state)) return <ScreenIndex demo={demo} />;
  const rest: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(sp)) if (k !== "state") rest[k] = one(v);
  const options = { stress: one(sp.stress) === "1", params: rest };
  return (
    <div data-testid="account-demo" data-screen={demo.key} data-state={state} key={`${state}-${options.stress}`}>
      {demo.render(state, options)}
    </div>
  );
}

function ScreenIndex({ demo }: { demo: AccountScreenDemo }) {
  return (
    <GalleryFrame title={`Account · ${demo.title}`}>
      <p className="mb-4 text-body text-cb-text-soft">
        {demo.boards.join(", ")} in each state, on fixtures{demo.built ? "" : ` (not built yet: ${demo.owner})`}. Add{" "}
        <code>&amp;stress=1</code> for the long-content variant.
      </p>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-1" data-testid="account-demo-index">
        {demo.states.map((s) => (
          <li key={s}>
            <Link
              className="inline-flex min-h-11 items-center font-mono text-label underline"
              href={`/dev/ui/account/${demo.key}?state=${s}`}
              prefetch={false}
            >
              {s}
            </Link>
          </li>
        ))}
      </ul>
    </GalleryFrame>
  );
}

async function WeeklySendNow({ job }: { job: string | undefined }) {
  const [{ getViewer }, { getFlags }] = await Promise.all([import("@/lib/auth/viewer"), import("@/lib/flags")]);
  const viewer = await getViewer();
  if (!viewer) {
    return (
      <p className="p-6 text-body" data-testid="weekly-send-now">
        Sign in first: the digest goes to the members of your time zone.
      </p>
    );
  }
  if (!(await getFlags(viewer))["account-v3"]) notFound();
  const { sendWeeklyNowAction } = await import("./weekly-action");
  const zone = viewer.user.timeZone || "UTC";
  return (
    <div className="flex flex-col items-start gap-3 p-6 text-body" data-testid="weekly-send-now" data-job={job && /^\d+$/.test(job) ? job : ""}>
      {job ? (
        <p role="status">
          {/^\d+$/.test(job) ? `Queued to run now (job ${job}).` : "Already queued this week."} Members of {zone} with the weekly opt-in and
          activity this week get it once.
        </p>
      ) : (
        <p>Send this week&apos;s digest now to the members of {zone} with the weekly opt-in. Once per zone and week.</p>
      )}
      <form action={sendWeeklyNowAction}>
        <button type="submit" className="min-h-11 rounded-cb border border-cb-border px-4" data-testid="weekly-send-now-submit">
          Send the weekly digest now
        </button>
      </form>
    </div>
  );
}
