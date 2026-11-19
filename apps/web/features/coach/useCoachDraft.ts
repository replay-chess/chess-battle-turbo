"use client";

// The coach's unsent question (phase-07 plan §4.2.4 "Draft"): `sessionStorage["rc:coach-draft:<gameRef>"]` (or
// `:general`), saved on every change debounced 300 ms, restored on mount, cleared on send. Every storage access is in
// try/catch: a private window, blocked site data or a full quota only lose the draft, never the screen. The pure parts
// (key, read, write) are exported for useCoachDraft.test.ts.
import { useEffect, useRef } from "react";
import { COACH_QUESTION_MAX_CHARS } from "@repo/contracts/limits";

export const DRAFT_PREFIX = "rc:coach-draft:";
export const DRAFT_DEBOUNCE_MS = 300;

/** The minimal Storage surface the draft needs (sessionStorage in the browser, a Map-backed fake in tests). */
export type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** `rc:coach-draft:<gameRef>` for a game thread, `rc:coach-draft:general` for the general thread. */
export function draftKey(scope: "game" | "general", gameRef: string | null | undefined): string {
  return `${DRAFT_PREFIX}${scope === "game" && gameRef ? gameRef : "general"}`;
}

/** The stored draft, at most 500 characters; "" when there is none or storage is unavailable. */
export function readDraft(storage: DraftStorage | null, key: string): string {
  if (!storage) return "";
  try {
    const v = storage.getItem(key);
    return typeof v === "string" ? v.slice(0, COACH_QUESTION_MAX_CHARS) : "";
  } catch {
    return "";
  }
}

/** Saves (or, for an empty or blank draft, removes) the draft. Returns false when storage refused it. */
export function writeDraft(storage: DraftStorage | null, key: string, text: string): boolean {
  if (!storage) return false;
  try {
    if (text.trim().length === 0) storage.removeItem(key);
    else storage.setItem(key, text.slice(0, COACH_QUESTION_MAX_CHARS));
    return true;
  } catch {
    return false;
  }
}

/** `window.sessionStorage`, or null where reading the accessor itself throws (blocked site data). */
export function sessionDraftStorage(): DraftStorage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * Mirrors `draft` into session storage (debounced) while `enabled`. The initial value is read by the caller with
 * `readDraft(sessionDraftStorage(), key)` before the reducer starts, so the first render already shows it. A pending
 * write is flushed on unmount and on `pagehide`, so a reload right after typing keeps the text.
 */
export function useCoachDraft(key: string, draft: string, enabled = true): void {
  const latest = useRef(draft);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    latest.current = draft;
    if (!enabled) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      writeDraft(sessionDraftStorage(), key, latest.current);
    }, DRAFT_DEBOUNCE_MS);
  }, [key, draft, enabled]);

  useEffect(() => {
    if (!enabled) return;
    const flush = () => {
      if (!timer.current) return;
      clearTimeout(timer.current);
      timer.current = null;
      writeDraft(sessionDraftStorage(), key, latest.current);
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [key, enabled]);
}
