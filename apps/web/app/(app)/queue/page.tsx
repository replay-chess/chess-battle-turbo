// `/queue` (phase-09 plan §3.1, §7.6; interface-check §0.3): with `play-hub-v3` on, a 308 to the v3 queue screen
// (`/play/online?tc=&pos=`, or the hub's Online tab for a time control outside the presets); off, the legacy queue
// page exactly as before. A next.config redirect cannot read flags, so the 308 is page-level until the §7.10 deletion
// PR replaces this file with a static rule. No loading.tsx above it, so permanentRedirect() is a real HTTP 308.
import { permanentRedirect } from "next/navigation";
import { LegacyQueuePage } from "@/features/play/legacy/LegacyQueuePage";
import { getViewer } from "@/lib/auth/viewer";
import { getFlags } from "@/lib/flags";
import { queueTargetOf, type SearchParamsRecord } from "./target";

export default async function QueuePage({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  const flags = await getFlags(await getViewer());
  if (flags["play-hub-v3"]) permanentRedirect(queueTargetOf(await searchParams));
  return <LegacyQueuePage />;
}
