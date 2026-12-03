// /settings/training (phase-10 plan §4.18, D15): members only, and only while P5's `train` flag is on. First paint:
// P5's training profile (one `training_profiles` PK read, shared with the layout's row summary) seeded into
// `qk.train.prefs()`; the weakness scope group (P6's `weakness` flag) reads TR-5 on the client.
import type { Metadata } from "next";
import { HydrationBoundary } from "@tanstack/react-query";
import { TrainingSection } from "@/features/settings/TrainingSection";
import { qk } from "@/lib/api/keys";
import { getTrainingSettings } from "@/lib/data/settings";
import { dehydrateFor, getServerQueryClient } from "@/lib/query/server";
import { createMetadata } from "@/lib/seo";
import { memberSectionGate } from "../gate";

export const metadata: Metadata = createMetadata({
  title: "Training · Settings",
  description: "Daily Mistake Bank and weakness profile settings.",
  path: "/settings/training",
  noIndex: true,
});

export default async function SettingsTrainingPage() {
  const { viewer, flags } = await memberSectionGate("training");
  const qc = getServerQueryClient();
  qc.setQueryData(qk.train.prefs(), await getTrainingSettings(viewer));
  return (
    <HydrationBoundary state={dehydrateFor(qc)}>
      <TrainingSection weaknessOn={!!flags.weakness} />
    </HydrationBoundary>
  );
}
