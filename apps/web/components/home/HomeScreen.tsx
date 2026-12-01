"use client";

// The live Home (phase-05 plan §4.1, §5.2 S1): reads qk.home() (seeded by the page, so first paint makes no request),
// listens on the user room (handlers/home.ts for the import and analysis rows; handlers/train.ts for the bank counts,
// both throttled to one refetch per 30 s), and reports `home_viewed` once per mount. A failed refetch keeps the cached
// screen; only a query with no data at all shows ErrorState (unlikely: the RSC seeds it). 402 on a refetch goes to the
// paywall through P1's reactToApiError (QueryProvider).
import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { ErrorState } from "@/components/data/ErrorState";
import { homeQuery } from "@/lib/api/queries/home";
import { useFlag } from "@/lib/flags/client";
import { trackTrain } from "@/lib/analytics/train-events";
import { homeRefetchInvalidator, useHomeEvents } from "@/lib/realtime/handlers/home";
import { useFlag } from "@/lib/flags/client";
import { useTrainEvents } from "@/lib/realtime/handlers/train";
import { useWeaknessEvents } from "@/lib/realtime/handlers/weakness";
import { homeViewState } from "./copy";
import { HomeSkeleton } from "./HomeSkeleton";
import { HomeView, type HomeTrack } from "./HomeView";

const BANK_REFETCH = homeRefetchInvalidator("bank");

const TRACK: HomeTrack = {
  continueClicked: (kind) => trackTrain("home_continue_clicked", { kind }),
  bankCtaClicked: (due) => trackTrain("home_bank_cta_clicked", { due: Math.min(due, 10_000) }),
  importClicked: (surface) => trackTrain("home_import_clicked", { surface }),
};

export function HomeScreen({ profileHref }: { profileHref: string }) {
  const q = useQuery(homeQuery());
  const playHubV3 = useFlag("play-hub-v3");
  useHomeEvents();
  // The bank-count events' Home refetches count as home.refetch{cause: "bank"} (plan §10.2).
  useTrainEvents({ invalidate: BANK_REFETCH });
  // P6 (phase-06 plan §5.5): `weakness:ready` lights the Train dot here and marks the bank line stale (flag on only).
  const weakness = useFlag("weakness");
  useWeaknessEvents({ enabled: weakness });

  const viewed = useRef(false);
  const data = q.data;
  useEffect(() => {
    if (viewed.current || !data) return;
    viewed.current = true;
    trackTrain("home_viewed", { state: homeViewState(data), due: Math.min(data.bank.due, 10_000), has_continue: data.continue !== null });
  }, [data]);

  if (data) return <HomeView data={data} profileHref={profileHref} track={TRACK} playHubV3={playHubV3} />;
  if (q.isPending) return <HomeSkeleton />;
  return (
    <div className="flex h-full min-h-0 items-center justify-center" data-rc-lock="">
      <ErrorState error={q.error} onRetry={() => q.refetch()} retrying={q.isFetching} object="your home page" />
    </div>
  );
}
