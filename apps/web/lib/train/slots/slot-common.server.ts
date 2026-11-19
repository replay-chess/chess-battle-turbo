// What the four lesson-slot providers share (phase-08 plan §4 S13, §10.1 `learn_lesson_slot_shown`): the `learn-v3`
// gate, P5's frozen card shape, and the reach event.
//
// - Gate: every slot is hidden while `learn-v3` is off for the viewer (S13: "hidden while `learn-v3` is off, and also
//   when its value is null"), so the earlier phases' payloads stay exactly as P5 shipped them.
// - Card: P5's slots carry P5's `LessonCard` `{slug, title ≤ 80, minutes, href}` (IC §0.19, frozen); P8's cards add
//   `sub`, which is dropped here.
// - Event: `learn_lesson_slot_shown {slot, slug, theme_matched}`, sampled once per member, slot and UTC day in this
//   server process, sent with posthog-node after the response (never delays or fails the read). The sample is per
//   process: a cold start may send a second one that day, which the reach funnel (first event per person and day)
//   absorbs.
//
// Not marked `import "server-only"`: P5's plain-node unit tests load bank.server.ts and today.server.ts, which import
// the providers; every importer is a server module.
import { after } from "next/server";
import { learnServerEvents, type LESSON_SLOTS } from "@repo/analytics";
import type { LessonCard as TrainLessonCard } from "@repo/contracts/http/train";
import { scheduleAfter } from "@/lib/api/context";
import { getFlags, type FlagViewer } from "@/lib/flags";

export type LessonSlot = (typeof LESSON_SLOTS)[number];

type FlagSource = (viewer: FlagViewer) => boolean | Promise<boolean>;
let flagSource: FlagSource | null = null;

/** Test seam for the `learn-v3` decision; returns a restore function. */
export function setLearnSlotsFlag(next: FlagSource | null): () => void {
  const previous = flagSource;
  flagSource = next;
  return () => {
    flagSource = previous;
  };
}

function isFlagViewer(v: unknown): v is FlagViewer {
  const o = v as { user?: { ref?: unknown; role?: unknown }; entitlement?: { member?: unknown } } | null;
  return typeof o?.user?.ref === "string" && typeof o.user.role === "string" && typeof o.entitlement?.member === "boolean";
}

/**
 * `learn-v3` for this viewer (per request: `getFlags` is React-cached on the viewer). A viewer the flags cannot read
 * (hand-built in an earlier phase's test) is off, so those payloads stay P5's.
 */
export async function learnSlotsOn(viewer: unknown): Promise<boolean> {
  if (!isFlagViewer(viewer)) return false;
  if (flagSource) return flagSource(viewer);
  return (await getFlags(viewer))["learn-v3"] === true;
}

const P5_TITLE_MAX = 80;

/** P8's card → P5's frozen `LessonCard` (no `sub`; the title cut to 80). */
export function p5Card(card: { slug: string; title: string; minutes: number; href: string }): TrainLessonCard {
  const title = card.title.length <= P5_TITLE_MAX ? card.title : `${card.title.slice(0, P5_TITLE_MAX - 1).trimEnd()}…`;
  return { slug: card.slug, title, minutes: card.minutes, href: card.href };
}

// ── learn_lesson_slot_shown ─────────────────────────────────────────────────────────────────────────────────────
type Capturer = {
  capture(e: { distinctId: string; event: string; properties: Record<string, unknown> }): void;
  flush(): Promise<void>;
};

export type SlotShown = { slot: LessonSlot; slug: string; themeMatched: boolean };
export type SlotEventSink = (properties: Record<string, unknown>, distinctId: string) => void;

let sink: SlotEventSink | null = null;
let capturer: Capturer | null | undefined;
/** `<day>|<ref>|<slot>` keys sent today by this process; cleared when the UTC day changes. */
const sent = new Set<string>();
let sentDay = "";
const SENT_MAX = 50_000;

/** Test seam: records the events instead of sending them (and forgets today's samples); returns a restore function. */
export function setSlotEventSink(next: SlotEventSink | null): () => void {
  const previous = sink;
  sink = next;
  sent.clear();
  return () => {
    sink = previous;
    sent.clear();
  };
}

/** True the first time (member, slot, UTC day) is seen by this process. Pure apart from the sample set. */
export function firstSampleOfDay(userRef: string, slot: LessonSlot, now: Date): boolean {
  const day = now.toISOString().slice(0, 10);
  if (day !== sentDay || sent.size >= SENT_MAX) {
    sent.clear();
    sentDay = day;
  }
  const key = `${day}|${userRef}|${slot}`;
  if (sent.has(key)) return false;
  sent.add(key);
  return true;
}

async function getCapturer(): Promise<Capturer | null> {
  if (capturer !== undefined) return capturer;
  const key = process.env.POSTHOG_PROJECT_KEY || process.env.NEXT_PUBLIC_POSTHOG_KEY;
  if (!key) {
    capturer = null;
    return capturer;
  }
  const { PostHog } = await import("posthog-node");
  capturer = new PostHog(key, { host: process.env.POSTHOG_HOST || "https://us.i.posthog.com", flushAt: 1, flushInterval: 0, disableGeoip: true });
  return capturer;
}

function appEnv(): "local" | "dev" | "test" | "production" {
  const env = process.env.NEXT_PUBLIC_APP_ENV;
  return env === "dev" || env === "test" || env === "production" ? env : "local";
}

async function send(shown: SlotShown, distinctId: string): Promise<void> {
  const parsed = learnServerEvents.learn_lesson_slot_shown.safeParse({ slot: shown.slot, slug: shown.slug, theme_matched: shown.themeMatched });
  if (!parsed.success) return;
  const properties = { ...(parsed.data as Record<string, unknown>), app_env: appEnv() };
  if (sink) {
    sink(properties, distinctId);
    return;
  }
  const client = await getCapturer();
  if (!client) return;
  client.capture({ distinctId, event: "learn_lesson_slot_shown", properties });
  await client.flush();
}

function keepAlive(promise: Promise<unknown>): void {
  try {
    after(promise);
  } catch {
    // Outside a request scope (a script, a plain-node test): the promise still runs on its own.
  }
}

/** Records that a slot showed a lesson (sampled per `now`'s UTC day; after the response; never throws). */
export function noteSlotShown(viewer: { ref: string }, shown: SlotShown, now: Date): void {
  if (!firstSampleOfDay(viewer.ref, shown.slot, now)) return;
  scheduleAfter(() => send(shown, viewer.ref), keepAlive, () => undefined);
}
