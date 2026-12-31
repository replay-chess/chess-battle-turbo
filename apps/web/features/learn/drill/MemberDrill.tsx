"use client";

/**
 * MemberDrill (phase-08 plan §4 S11 P8b, §5.3 S11): WP-4's `LineDrill` with the member save lit. The public drill pages
 * (`/learn/openings`, `/learn/openings/drill/[slug]`) render this instead of `LineDrill` (a server page cannot pass the
 * `onComplete` / `completion` functions itself). Same props as `LineDrill`; everything else is the drill's own.
 *
 * - `out` / `none` / `lapsed` visitors: LineDrill's default completion (the trial or renew CTA, no request).
 * - members: at completion `useDrillSave` sends LRN-3 (lazy chunk) and the completion shows the save states:
 *   `complete_saving` (the primary button's spinner), `complete_member` ("In your review queue · {dueLabel}"),
 *   `complete_save_failed` (Retry; offline: "Saved on this device"), the inline trial CTA on a stale claim's 402, and
 *   LineDrill's local completion when LRN-3 answers 404 (`learn-v3` off).
 * The save state is on `data-testid="drill-save"` (`data-state`), inside the completion line.
 */
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { LineDrill, type DrillCompletionContext, type DrillCompletionView, type LineDrillProps } from "@/components/learn/LineDrill";
import { MemberCta } from "@/components/learn/MemberCta";
import { useVisitor } from "@/components/learn/useVisitor";
import { saveLine, saveStateName, type DrillSaveState } from "./drill-save-core";
import { useDrillSave, type DrillSave } from "./useDrillSave";

/** Lines shorter than this are not drilled (DRILL_MIN_PLIES; the contract constant lives in a zod module). */
const MIN_PLIES = 4;

export function MemberDrill(props: LineDrillProps) {
  const visitor = useVisitor();
  const slug = props.drill.slug;
  const member = visitor === "member" && props.drill.plies.uci.length >= MIN_PLIES;
  const save = useDrillSave(slug, { enabled: member });
  return (
    <LineDrill
      {...props}
      onComplete={(result) => {
        props.onComplete?.(result);
        if (member) save.save(result);
      }}
      completion={(ctx) => {
        const own = props.completion?.(ctx);
        if (own) return own;
        if (ctx.visitor !== "member" || !member) return null;
        return memberCompletion(save, ctx);
      }}
    />
  );
}

/** The member's completion for the current save state (null = LineDrill's local view). */
export function memberCompletion(save: Pick<DrillSave, "state" | "retry" | "reset">, ctx: DrillCompletionContext): DrillCompletionView | null {
  // Between the completion render and the save starting (one effect later) the run is already saving.
  const state: DrillSaveState = save.state ?? { kind: "saving" };
  if (state.kind === "local") return null;
  const again = (
    <Button
      variant="secondary"
      size="lg"
      onClick={() => {
        save.reset();
        ctx.again();
      }}
      data-testid="drill-again"
    >
      Again
    </Button>
  );
  const study = (
    <Button asChild size="lg" className="flex-1">
      <Link href={ctx.studyHref} data-testid="drill-study">
        Study the Ideas
      </Link>
    </Button>
  );
  let primary: React.ReactNode;
  switch (state.kind) {
    case "saving":
      primary = (
        <Button size="lg" className="flex-1" loading loadingLabel="Saving…" data-testid="drill-saving">
          Study the Ideas
        </Button>
      );
      break;
    case "save_failed":
      primary = (
        <Button size="lg" className="flex-1" onClick={() => save.retry()} data-testid="drill-retry">
          Retry
        </Button>
      );
      break;
    case "denied":
      primary = (
        <MemberCta
          memberHref={`/learn/openings/drill/${ctx.slug}`}
          memberLabel="Again"
          returnTo={`/learn/openings/drill/${ctx.slug}`}
          block
          className="flex-1"
          visitor="none"
          data-testid="drill-cta"
        />
      );
      break;
    default:
      primary = study;
  }
  return {
    body: (
      <>
        <CheckIcon />
        <span data-testid="drill-save" data-state={saveStateName(state)} aria-live="polite">
          {saveLine(state)}
        </span>
      </>
    ),
    actions: (
      <div className="flex w-full gap-1.5">
        {primary}
        {again}
      </div>
    ),
  };
}

function CheckIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="mt-0.5 shrink-0 text-cb-good">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}
