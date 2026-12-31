// PostHog identity (phase-11 plan §8.5 "identify(me.user.ref) is called by the (app) layout island once PostHog has
// loaded", §10.1 super properties, §10.3 "Sentry.setUser({ id: referenceId })"; owner WP-G).
//
// With NEXT_PUBLIC_CONSENT_BAR on, PostHog may load late (after the visitor's choice) or never, and the root has no
// viewer: the Clerk/TanStack layouts' island (app/components/PostHogIdentify.tsx, on branch) calls
// `usePosthogIdentity(ref, memberState)`, which identifies by the user's **reference id** (never the Clerk id, the
// email or the name) whenever analytics is allowed, and again if consent arrives later on the same page. Signed out,
// an identified client is reset. Sentry's user is `{ id: ref }` (errors are essential; no consent needed, no PII).
"use client";

import { useEffect, useSyncExternalStore } from "react";
import { analyticsAllowed, subscribeConsent } from "@/lib/consent/store";
import { withSentry } from "@/lib/sentry/lazy";
import { withPosthog } from "./posthog-client";
import { noteMemberState, type MemberState } from "./super-props";

/** The `member_state` super property of an entitlement (qk.me()). */
export function memberStateOf(entitlement: { member: boolean; trial: { active: boolean } } | null | undefined): MemberState {
  if (!entitlement) return "unknown";
  if (entitlement.trial.active) return "trial";
  return entitlement.member ? "member" : "free";
}

/**
 * fix-r28: the PERSON property `member_state` of a viewer: free | trial | member, the values the server sets on
 * `entitlement_changed` (lib/billing/fanout.ts). Unknown (the entitlement has not loaded) → null: nothing is set.
 * fix-r29: the event's super property uses the same three words (it said `none` where the person said `free`).
 */
export function personMemberState(memberState: MemberState): "free" | "trial" | "member" | null {
  return memberState === "unknown" ? null : memberState;
}

/**
 * localStorage key of the last person `member_state` this browser sent (`<ref>:<state>`). Named `ph_…` so a consent
 * withdrawal deletes it with PostHog's own keys (lib/consent/apply.ts `isPosthogKey`). Only written while analytics
 * is allowed (identifyViewer runs through the consent-gated client).
 */
export const PERSON_STATE_KEY = "ph_rc_person_state";

function lastSentPersonState(): string | null {
  try {
    return window.localStorage.getItem(PERSON_STATE_KEY);
  } catch {
    return null;
  }
}

function rememberSentPersonState(value: string): void {
  try {
    window.localStorage.setItem(PERSON_STATE_KEY, value);
  } catch {
    // Storage blocked: the property is sent once per page load, as before.
  }
}

/**
 * Identifies (ref) or resets (null) the PostHog client; a no-op until analytics is allowed and the client loads.
 * fix-r28: `identify` also sets the person property `member_state` (the super property of the same name only tags
 * this browser's events; the person property lets every event of the person, server ones included, be split by it).
 */
export function identifyViewer(ref: string | null, memberState: MemberState = "unknown"): void {
  withPosthog((posthog) => {
    if (ref) {
      const state = personMemberState(memberState);
      const person = state ? { member_state: state } : undefined;
      // fix-r29: a `$set` event went out on every page load (37 in one walk): the person property was set again on
      // each load. It is sent with the identify, and after that only when the value differs from what this browser
      // last sent for this person.
      const key = `${ref}:${state ?? ""}`;
      const changed = Boolean(state) && lastSentPersonState() !== key;
      if (posthog.get_distinct_id() !== ref) posthog.identify(ref, person);
      else if (person && changed) posthog.setPersonProperties(person);
      if (changed) rememberSentPersonState(key);
      posthog.register({ signed_in: true, member_state: memberState });
    } else {
      if (posthog._isIdentified()) posthog.reset();
      posthog.register({ signed_in: false, member_state: "unknown" });
    }
  });
}

/** Sentry's user: the reference id only (cleared at sign-out by lib/auth/sign-out.ts). */
export function setSentryViewer(ref: string | null): void {
  withSentry((sentry) => sentry.setUser(ref ? { id: ref } : null));
}

const getServerSnapshot = () => false;

/** The island hook: keeps PostHog's identity and Sentry's user in step with the viewer and with consent. */
export function usePosthogIdentity(ref: string | null, memberState: MemberState, ready: boolean): void {
  const allowed = useSyncExternalStore(subscribeConsent, analyticsAllowed, getServerSnapshot);
  // fix-r29: what this page knows of the viewer, for PostHog's init (it loads on idle, after this effect): the first
  // events of the load carry the right `member_state` instead of `unknown`. No consent needed: memory only.
  useEffect(() => {
    if (ready) noteMemberState(ref ? memberState : "unknown");
  }, [ready, ref, memberState]);
  useEffect(() => {
    if (!ready) return;
    setSentryViewer(ref);
  }, [ready, ref]);
  useEffect(() => {
    if (!ready || !allowed) return;
    identifyViewer(ref, memberState);
  }, [ready, allowed, ref, memberState]);
}
