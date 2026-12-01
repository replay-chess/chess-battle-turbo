// /dev/ui/p11/pwa-update (phase-11 plan S23; board V3PwaUpdate): `state=ready|refreshing|later|in_game` over the real
// app shell with a demo member, for design review. The live prompt (UpdatePromptRoot, lib/pwa/useUpdate.ts) is
// exercised from a real bot game by e2e/specs/system/pwa-update.spec.ts.
import type { Metadata } from "next";
import { AppShellView } from "@/components/shell/AppShellView";
import { DemoContent } from "../../shell/DemoContent";
import { DEMO_USERS } from "../../shell/demo-users";
import { UpdateDemo, type UpdateDemoState } from "./UpdateDemo";

export const metadata: Metadata = { title: "Update Prompt Demo", robots: { index: false, follow: false } };

type Params = Record<string, string | string[] | undefined>;
const STATES: readonly UpdateDemoState[] = ["ready", "refreshing", "later", "in_game"];

export default async function UpdateDemoPage({ searchParams }: { searchParams: Promise<Params> }) {
  const p = await searchParams;
  const raw = Array.isArray(p.state) ? p.state[0] : p.state;
  const state = (STATES as readonly string[]).includes(raw ?? "") ? (raw as UpdateDemoState) : "ready";
  return (
    <AppShellView user={DEMO_USERS.member} demo currentKey={state === "in_game" ? "play" : "home"}>
      <>
        <DemoContent content="page" />
        <UpdateDemo initial={state} />
      </>
    </AppShellView>
  );
}
