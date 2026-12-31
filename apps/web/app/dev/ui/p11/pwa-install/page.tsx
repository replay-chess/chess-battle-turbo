// /dev/ui/p11/pwa-install (phase-11 plan S22; boards V3PwaInstall, V3AndroidPwaInstall, V3iPhonePwaInstall,
// V3iPadPPwaInstall): every state of the four install prompts over the real app shell with a demo member, for design
// review. `platform=chromium|android|ios|ipad`; Chromium/Android `state=prompt|installing|installed|snoozed|gone`, iOS/iPad
// `state=steps|dismissed|gone`; `step=1|2|3` and `auto=0` hold a step still (screenshots). The live prompt
// (InstallPromptRoot, lib/pwa) is reached from a real (app) page by e2e/specs/system/pwa-install.spec.ts.
import type { Metadata } from "next";
import { AppShellView } from "@/components/shell/AppShellView";
import { DemoContent } from "../../shell/DemoContent";
import { DEMO_USERS } from "../../shell/demo-users";
import { InstallDemo, type InstallDemoPlatform, type InstallDemoState } from "./InstallDemo";

export const metadata: Metadata = { title: "Install Prompt Demo", robots: { index: false, follow: false } };

type Params = Record<string, string | string[] | undefined>;
const PLATFORMS: readonly InstallDemoPlatform[] = ["chromium", "android", "ios", "ipad"];
const CHROMIUM_STATES: readonly InstallDemoState[] = ["prompt", "installing", "installed", "snoozed", "gone"];
const IOS_STATES: readonly InstallDemoState[] = ["steps", "dismissed", "gone"];
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export default async function InstallDemoPage({ searchParams }: { searchParams: Promise<Params> }) {
  const p = await searchParams;
  const platform = (PLATFORMS as readonly string[]).includes(one(p.platform)) ? (one(p.platform) as InstallDemoPlatform) : "chromium";
  const ios = platform === "ios" || platform === "ipad";
  const states = ios ? IOS_STATES : CHROMIUM_STATES;
  const state = (states as readonly string[]).includes(one(p.state)) ? (one(p.state) as InstallDemoState) : states[0]!;
  const step = Number(one(p.step));
  return (
    <AppShellView user={DEMO_USERS.member} demo currentKey={platform === "android" || platform === "ios" ? "play" : "home"}>
      <>
        <DemoContent content="page" />
        <InstallDemo
          key={`${platform}:${state}`}
          platform={platform}
          initial={state}
          step={step === 2 || step === 3 ? step : 1}
          auto={one(p.auto) !== "0"}
        />
      </>
    </AppShellView>
  );
}
