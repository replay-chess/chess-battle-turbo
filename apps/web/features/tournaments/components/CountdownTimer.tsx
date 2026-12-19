"use client";
// A countdown on the shared ticker (phase-12 plan §4.2 "Interactions", §4.3, §4.4 "Ends in"): `role="timer"` with
// `aria-live="off"` (a screen reader is never interrupted every second) and a visually hidden absolute time ("Starts at
// 19:00 your time"). Times are on the server clock (useNow + the payload's `serverNow`). `onZero` fires once when the
// count reaches 0 (the join page refetches the invite model, the lobby invalidates the snapshot).
import { useEffect, useRef } from "react";
import { mmss, startsInLabel } from "../copy";
import { useNow } from "../useNow";

export type CountdownTimerProps = {
  /** The target on the server clock (epoch ms); null shows "—". */
  target: number | null;
  serverNow?: number | null;
  frozenNow?: number;
  /** `starts`: "2h 14m" / "4:12" / "Started"; `clock`: "18:42" (m:ss, never a word). */
  format?: "starts" | "clock";
  className?: string;
  /** The visually hidden absolute time. */
  srLabel?: string;
  onZero?: () => void;
  "data-testid"?: string;
};

export function CountdownTimer({ target, serverNow, frozenNow, format = "starts", className, srLabel, onZero, "data-testid": testId }: CountdownTimerProps) {
  const now = useNow({ serverNow, frozenNow });
  const left = target === null ? null : target - now;
  const fired = useRef(false);
  const zero = left !== null && left <= 0;
  useEffect(() => {
    if (!zero || fired.current || frozenNow !== undefined) return;
    fired.current = true;
    onZero?.();
  }, [zero, onZero, frozenNow]);
  const text = left === null ? "—" : format === "clock" ? mmss(left) : startsInLabel(left);
  return (
    <span className={className} data-testid={testId}>
      <span role="timer" aria-live="off" data-left={left ?? undefined}>
        {text}
      </span>
      {srLabel ? <span className="sr-only">{srLabel}</span> : null}
    </span>
  );
}

/** Milliseconds left until `target` on the server clock (for screens that need the number, not the text). */
export function useMsLeft(target: number | null, opts: { serverNow?: number | null; frozenNow?: number }): number | null {
  const now = useNow(opts);
  return target === null ? null : target - now;
}
