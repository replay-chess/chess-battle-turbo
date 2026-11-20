// /dev/ui/p11/error-global (phase-11 plan S18; board V3ErrorGlobal `light`, `dark`, `reloading`; owner WP-D): the
// global error page's view for design review, `?state=`, `?clear=1` (the loop guard's button), `?event=0` (no Event ID:
// Sentry did not load). The live page is reached from /dev/throw?where=layout.
import type { Metadata } from "next";
import { GLOBAL_ERROR_CSS, GlobalErrorView } from "@/components/system/GlobalErrorView";

export const metadata: Metadata = { title: "Global Error Demo", robots: { index: false, follow: false } };

type Params = Record<string, string | string[] | undefined>;
const pick = <T extends string>(v: string | string[] | undefined, allowed: readonly T[], fallback: T): T => {
  const s = Array.isArray(v) ? v[0] : v;
  return s && (allowed as readonly string[]).includes(s) ? (s as T) : fallback;
};
const STATES = ["light", "dark", "reloading"] as const;

export default async function GlobalErrorDemo({ searchParams }: { searchParams: Promise<Params> }) {
  const p = await searchParams;
  const state = pick(p.state, STATES, "light");
  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: GLOBAL_ERROR_CSS }} />
      <GlobalErrorView
        busy={state === "reloading"}
        clear={p.clear === "1"}
        eventId={p.event === "0" ? null : "0b91e44d2c7a4e1f9a1b0123456789ab"}
        scheme={state === "dark" ? "dark" : "light"}
      />
    </>
  );
}
