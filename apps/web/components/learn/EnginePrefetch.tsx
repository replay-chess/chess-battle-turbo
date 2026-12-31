"use client";

/**
 * EnginePrefetch (P8 plan S2, S14, §9.5): warms the HTTP cache with the engine files (P2's `prefetchEngine()`:
 * `<link rel="prefetch">` of the glue and the WASM, once per page, skipped on Save-Data/2G) for **members only**,
 * when they show intent: pointer over, focus on or touch of the wrapped CTA, or after `idleMs` (3 s) of the page
 * being idle. Never executes the engine (plan §9.5). Non-members and the static HTML get the children unchanged.
 *
 * `display: contents` wrapper, so the CTA's layout is untouched.
 */
import { useEffect } from "react";
import { prefetchEngine } from "@/features/engine/prefetch";
import { enginePrefetchCrumb } from "@/lib/learn/breadcrumbs";
import { useVisitor } from "./useVisitor";

export type EnginePrefetchProps = {
  children?: React.ReactNode;
  /** Idle prefetch delay; default 3000 ms (plan S2). `null` = intent only. */
  idleMs?: number | null;
};

export const ENGINE_PREFETCH_IDLE_MS = 3_000;

export function EnginePrefetch({ children, idleMs = ENGINE_PREFETCH_IDLE_MS }: EnginePrefetchProps) {
  const member = useVisitor() === "member";

  useEffect(() => {
    if (!member || idleMs === null) return;
    let idleHandle: number | null = null;
    const timer = window.setTimeout(() => {
      const warm = () => {
        enginePrefetchCrumb("idle");
        prefetchEngine();
      };
      if (typeof window.requestIdleCallback === "function") idleHandle = window.requestIdleCallback(warm, { timeout: 2_000 });
      else warm();
    }, idleMs);
    return () => {
      window.clearTimeout(timer);
      if (idleHandle !== null && typeof window.cancelIdleCallback === "function") window.cancelIdleCallback(idleHandle);
    };
  }, [member, idleMs]);

  if (!member) return <>{children}</>;
  const onIntent = () => {
    enginePrefetchCrumb("intent");
    prefetchEngine();
  };
  return (
    <span className="contents" onPointerEnter={onIntent} onFocusCapture={onIntent} onTouchStart={onIntent} data-engine-prefetch="">
      {children}
    </span>
  );
}
