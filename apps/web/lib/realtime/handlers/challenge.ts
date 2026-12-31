// User-room events → friend challenges (phase-09 plan §5.5, §5.4; owner WP-F):
//
//   challenge:accepted {code, gameRef, by}   the creator's share page for that code: `joined` → the game in 1 s
//                                            (useChallengeWatch); every other tab and page: a toast "{name} accepted
//                                            your challenge" with Go to the Board. Either way `qk.games.challenge(code)`
//                                            is patched to accepted (no fetch).
//   challenge:declined {code, by}            the share page: toast "{name} declined. The link still works for someone
//                                            else." (D3: the link stays open); elsewhere the same toast.
//   challenge:invited {code, from, tc}       fix-r7: the opponent of a finished game made a new challenge for this member
//                                            ("New Challenge with <name>" on the result card): a toast with Accept, which
//                                            opens the join page (useChallengeInvites, mounted by PlayUserEvents).
//
// The share page registers the code it shows (`watchChallenge`), so the global hook (mounted once by the (app) layout
// for signed-in viewers with `play-hub-v3` on) stays quiet for that code and the page owns the reaction. The global hook
// listens wherever a socket is up (pages that boot RealtimeBoot: Home, the archive, a game, a review, the Play screens);
// it never opens one itself, and re-subscribes on navigation. Frames are
// validated in dev/test only (validate.dev.ts); production trusts the server's registry-checked emit.
import { useEffect, useRef } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { ChallengePublic } from "@repo/contracts/http/challenges";
import { qk } from "@/lib/api/keys";
import { getRealtime } from "../connection";
import { loadFrameValidator } from "../validate.dev";

export const CHALLENGE_EVENTS = ["challenge:accepted", "challenge:declined"] as const;
export type ChallengeEventName = (typeof CHALLENGE_EVENTS)[number];

export type ChallengeAcceptedFrame = { v: 1; code: string; gameRef: string; by: { displayName: string } };
export type ChallengeDeclinedFrame = { v: 1; code: string; by: { displayName: string } };
export type ChallengeFrame = ChallengeAcceptedFrame | ChallengeDeclinedFrame;

const CODE = /^[0-9A-HJKMNP-TV-Z]{8}$/;
const REF = /^c[a-z0-9]{20,31}$/;

/** A frame the handlers may act on (shape-checked in every build: the toast's link must point at a game). */
export function challengeFrameOf(name: ChallengeEventName, frame: unknown): ChallengeFrame | null {
  if (!frame || typeof frame !== "object") return null;
  const f = frame as Partial<ChallengeAcceptedFrame>;
  if (typeof f.code !== "string" || !CODE.test(f.code)) return null;
  const by = typeof f.by?.displayName === "string" && f.by.displayName.trim() ? f.by.displayName.trim() : "Your friend";
  if (name === "challenge:accepted") {
    if (typeof f.gameRef !== "string" || !REF.test(f.gameRef)) return null;
    return { v: 1, code: f.code, gameRef: f.gameRef, by: { displayName: by } };
  }
  return { v: 1, code: f.code, by: { displayName: by } };
}

/** `challenge:accepted` → the cached projection reads accepted with the game (the share page and the hub read it). */
export function applyChallengeAccepted(qc: QueryClient, ev: ChallengeAcceptedFrame): void {
  qc.setQueryData<ChallengePublic>(qk.games.challenge(ev.code), (c) => (c ? { ...c, status: "accepted", gameRef: ev.gameRef } : c));
}

/** Toast copy (§5.5). */
export const acceptedToast = (ev: Pick<ChallengeFrame, "by">) => `${ev.by.displayName} accepted your challenge`;
export const declinedToast = (ev: Pick<ChallengeFrame, "by">) => `${ev.by.displayName} declined. The link still works for someone else.`;

// ── Which codes a mounted share page owns ───────────────────────────────────────────────────────────────────────────
const watched = new Map<string, number>();

/** The share page owns this code's reaction while mounted; returns the release. */
export function watchChallenge(code: string): () => void {
  watched.set(code, (watched.get(code) ?? 0) + 1);
  return () => {
    const n = (watched.get(code) ?? 1) - 1;
    if (n <= 0) watched.delete(code);
    else watched.set(code, n);
  };
}

export function isWatchedChallenge(code: string): boolean {
  return watched.has(code);
}

function validateDev(name: string, payload: unknown): void {
  if (process.env.NODE_ENV === "production") return;
  void loadFrameValidator().then((validate) => validate?.(name, payload));
}

export type ChallengeHandlers = {
  onAccepted?: (ev: ChallengeAcceptedFrame) => void;
  onDeclined?: (ev: ChallengeDeclinedFrame) => void;
  /** A reconnect that may have missed frames (P2's resync rule: a new bootId or a useq gap). */
  onResync?: () => void;
};

/**
 * Subscribes to the two events on the user room (the "user" hold) for as long as `enabled`. `filter` limits the
 * handlers to frames it accepts (the share page: its own code; the global hook: codes no page watches).
 */
export function useChallengeEvents(
  handlers: ChallengeHandlers & {
    enabled?: boolean;
    filter?: (code: string) => boolean;
    /** Re-subscribes when it changes (the global hook passes the pathname: a page may boot the socket later). */
    epoch?: string;
  },
): void {
  const qc = useQueryClient();
  const { enabled = true, epoch } = handlers;
  // The latest handlers without resubscribing on every render (the subscription runs once per enable).
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });

  useEffect(() => {
    const rt = getRealtime();
    if (!rt || !enabled) return;
    const release = rt.acquire("user");
    const offs = CHALLENGE_EVENTS.map((name) =>
      rt.on<{ useq?: unknown }>(name, (raw) => {
        if (raw && typeof raw === "object" && typeof raw.useq === "number") rt.noteUseq(raw.useq);
        validateDev(name, raw);
        const ev = challengeFrameOf(name, raw);
        if (!ev) return;
        if (latest.current.filter && !latest.current.filter(ev.code)) return;
        if (name === "challenge:accepted") {
          applyChallengeAccepted(qc, ev as ChallengeAcceptedFrame);
          latest.current.onAccepted?.(ev as ChallengeAcceptedFrame);
        } else {
          latest.current.onDeclined?.(ev as ChallengeDeclinedFrame);
        }
      }),
    );
    const offHello = rt.onHello((_hello, resync) => {
      if (resync) latest.current.onResync?.();
    });
    return () => {
      for (const off of offs) off();
      offHello();
      release();
    };
  }, [qc, enabled, epoch]);
}

// ── fix-r7: a new challenge after a finished game (`challenge:invited`) ─────────────────────────────────────────────
export type ChallengeInvitedFrame = { v: 1; code: string; from: { displayName: string }; tc: string };

/** A frame the toast may act on (its link must be a challenge code). */
export function invitedFrameOf(frame: unknown): ChallengeInvitedFrame | null {
  if (!frame || typeof frame !== "object") return null;
  const f = frame as Partial<ChallengeInvitedFrame>;
  if (typeof f.code !== "string" || !CODE.test(f.code)) return null;
  const from = typeof f.from?.displayName === "string" && f.from.displayName.trim() ? f.from.displayName.trim() : "Your opponent";
  const tc = typeof f.tc === "string" && /^\d{1,2}\+\d{1,2}$/.test(f.tc) ? f.tc : null;
  return { v: 1, code: f.code, from: { displayName: from }, tc: tc ?? "" };
}

/** "Martin challenges you to a new game (3+2)". */
export const invitedToast = (ev: ChallengeInvitedFrame) => `${ev.from.displayName} challenges you to a new game${ev.tc ? ` (${ev.tc})` : ""}`;

/** The join page of an invite. */
export const invitedHref = (ev: Pick<ChallengeInvitedFrame, "code">) => `/join/${ev.code}`;

/** Subscribes to `challenge:invited` on the user room while mounted (re-subscribes when `epoch` changes). */
export function useChallengeInvites(onInvite: (ev: ChallengeInvitedFrame) => void, epoch?: string): void {
  const latest = useRef(onInvite);
  useEffect(() => {
    latest.current = onInvite;
  });
  useEffect(() => {
    const rt = getRealtime();
    if (!rt) return;
    const release = rt.acquire("user");
    const off = rt.on<{ useq?: unknown }>("challenge:invited", (raw) => {
      if (raw && typeof raw === "object" && typeof raw.useq === "number") rt.noteUseq(raw.useq);
      validateDev("challenge:invited", raw);
      const ev = invitedFrameOf(raw);
      if (ev) latest.current(ev);
    });
    return () => {
      off();
      release();
    };
  }, [epoch]);
}
