"use client";

// The Train hub's "Opening lines" row (phase-08 plan §4 S13 L5, D8-10; no board of its own: the All training row of
// DR/V3TrainHub). `TrainToday.openingLines` is absent while `learn-v3` is off; the row shows from the first saved line.
// With lines due it starts an `openings` session (W2 `POST /api/train/sessions {kind: "openings"}`, Idempotency-Key,
// through the hub's useStartSession) and opens the runner; with none due it reads "Next due Tomorrow 08:00" and opens
// the openings guide.
import Link from "next/link";
import { ArrowRight, ListTree } from "lucide-react";
import type { TrainToday } from "@repo/contracts/http/train";
import { isApiError } from "@/lib/api/errors";
import { cn } from "@/lib/utils";
import { openingLinesModel } from "./learn-rows";
import { useStartSession } from "./useStartSession";

function StartRow({ sub, className }: { sub: string; className: string }) {
  const start = useStartSession();
  const limited = start.isError && isApiError(start.error) && start.error.code === "rate_limited";
  return (
    <button
      type="button"
      className={cn(className, "w-full cursor-pointer border-x-0 border-t-0 bg-transparent text-left font-[inherit] disabled:cursor-progress")}
      disabled={start.isPending}
      aria-busy={start.isPending || undefined}
      onClick={() => start.mutate({ kind: "openings", source: "hub" })}
      data-testid="train-all-openings"
    >
      <ListTree aria-hidden="true" className="size-5 shrink-0" strokeWidth={1.75} />
      <span className="flex min-w-0 flex-auto flex-col">
        <span className="font-medium">Opening lines</span>
        <span className="text-ui text-cb-text-soft" role={limited ? "status" : undefined}>
          {start.isPending ? "Starting…" : limited ? "Too many starts. Try again in a moment." : sub}
        </span>
      </span>
      <ArrowRight aria-hidden="true" className="size-4 shrink-0" />
    </button>
  );
}

export function OpeningLinesRow({ lines, className }: { lines: TrainToday["openingLines"]; className: string }) {
  const m = openingLinesModel(lines);
  if (!m) return null;
  if (m.kind === "start") return <StartRow sub={m.sub} className={className} />;
  return (
    <Link href={m.href} className={className} data-testid="train-all-openings">
      <ListTree aria-hidden="true" className="size-5 shrink-0" strokeWidth={1.75} />
      <span className="flex min-w-0 flex-auto flex-col">
        <span className="font-medium">Opening lines</span>
        <span className="text-ui text-cb-text-soft">{m.sub}</span>
      </span>
      <ArrowRight aria-hidden="true" className="size-4 shrink-0" />
    </Link>
  );
}
