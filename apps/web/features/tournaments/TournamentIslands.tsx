"use client";
// The (app) layout's tournament island (phase-12 plan §1.1 "Reminders", D12-10), loaded after hydration so the
// listener is not in the first-load JS of every app page (the blocking bundle budgets); `ssr: false` keeps it out of
// the server render. Rendered for signed-in viewers while `tournaments-v3` is on.
import dynamic from "next/dynamic";

const TournamentUserEvents = dynamic(() => import("./TournamentUserEvents").then((m) => m.TournamentUserEvents), { ssr: false });

export function TournamentIslands() {
  return <TournamentUserEvents />;
}
