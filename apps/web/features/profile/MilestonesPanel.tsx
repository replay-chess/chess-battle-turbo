"use client";

// The Milestones tab (phase-10 plan §4.1, §8.9): achieved (newest first), then the NEXT goals with a ProgressBar at
// 45 % opacity. Own page: ME-21; others: PLY-5.
import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import type { MilestonesData } from "@repo/contracts/http/players";
import { Card } from "@/components/ui/card";
import { ProgressBar } from "@/components/ui/progress";
import { COPY } from "./copy";
import { milestonesQuery } from "./data";
import { MilestoneCard } from "./OverviewPanel";
import { trackProfile } from "./telemetry";

export function MilestonesPanel(props: { username: string; own: boolean; demo?: MilestonesData }) {
  const q = useQuery({ ...milestonesQuery(props.username, props.own), enabled: !props.demo });
  const data = props.demo ?? q.data;
  // §10.1 `profile_milestones_viewed`: once, when the tab's rows arrived.
  const counts = q.data ? { achieved: Math.min(q.data.achieved.length, 1_000), next: Math.min(q.data.next.length, 100) } : null;
  useEffect(() => {
    if (counts && !props.demo) trackProfile("profile_milestones_viewed", counts);
  }, [counts === null]); // eslint-disable-line react-hooks/exhaustive-deps -- one event per tab view
  if (!data) {
    return q.isError ? (
      <p className="text-body text-cb-bad" role="alert">
        {COPY.tabError}
      </p>
    ) : (
      <div className="h-40 animate-rc-shimmer bg-cb-fill" aria-hidden />
    );
  }
  return (
    <div className="grid gap-4 md:grid-cols-2" data-testid="profile-milestones">
      <Card className="flex flex-col gap-3">
        <h2 className="font-serif text-xl text-cb-text">{COPY.milestones}</h2>
        {data.achieved.length === 0 ? <p className="text-body text-cb-text-soft">{COPY.milestonesEmpty}</p> : null}
        {data.achieved.map((m) => (
          <MilestoneCard key={`${m.kind}:${m.key}`} item={m} />
        ))}
      </Card>
      <Card className="flex flex-col gap-3">
        <h2 className="font-serif text-xl text-cb-text">{COPY.next}</h2>
        {data.next.map((m) => (
          <div key={`${m.kind}:${m.key}`} className="flex flex-col gap-2">
            <MilestoneCard item={m} next />
            <div className="opacity-45">
              <ProgressBar value={Math.min(m.progress, m.target)} max={Math.max(1, m.target)} label={m.title} />
            </div>
          </div>
        ))}
      </Card>
    </div>
  );
}
