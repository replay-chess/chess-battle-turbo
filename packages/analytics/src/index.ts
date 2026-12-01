// @repo/analytics: the one event registry (phase-01 plan §10.1, CT X6).
//
// Every PostHog event is declared once in src/events/<area>.ts as a strict zod
// schema. Client helpers (`trackShell`, `trackSystem`, later `track`) import the
// TYPES from here only (`import type { EventProps } from "@repo/analytics"`), so
// zod never reaches the browser bundle. The schemas are parsed in Node by the
// e2e telemetry fixture (apps/web/e2e/fixtures/telemetry.ts).
//
// Adding a phase's events: create src/events/<area>.ts, spread it into EVENTS
// below, and add its test beside it.
import { z } from "zod";
import { accountsClientEvents, accountsEvents, accountsServerEvents } from "./events/accounts";
import { billingClientEvents, billingEvents, billingServerEvents } from "./events/billing";
import { coachClientEvents, coachEvents, coachServerEvents } from "./events/coach";
import { gameClientEvents, gameEvents, gameServerEvents, gameSocketEvents } from "./events/game";
import { homeClientEvents, homeEvents } from "./events/home";
import { importEvents, importServerEvents } from "./events/import";
import { learnClientEvents, learnEvents, learnServerEvents } from "./events/learn";
import { onboardingClientEvents, onboardingEvents, onboardingServerEvents } from "./events/onboarding";
import { playClientEvents, playEvents, playServerEvents } from "./events/play";
import { reviewClientEvents, reviewEvents, reviewServerEvents } from "./events/review";
import { shellEvents } from "./events/shell";
import { systemClientEvents, systemEvents, systemServerEvents } from "./events/system";
import { trainClientEvents, trainEvents, trainServerEvents } from "./events/train";
import { weaknessClientEvents, weaknessEvents, weaknessServerEvents } from "./events/weakness";

export { shellEvents, DESTINATION_KEYS, NAV_SURFACES, ACCOUNT_ACTIONS } from "./events/shell";
export { systemEvents, systemClientEvents, systemServerEvents } from "./events/system";
export { gameEvents, gameClientEvents, gameServerEvents, gameSocketEvents, GAME_OVER_CTAS, END_METHODS, GAME_PHASES } from "./events/game";
export { reviewEvents, reviewClientEvents, reviewServerEvents, bucket10, countBucketOf, COUNT_BUCKETS } from "./events/review";
export { billingEvents, billingClientEvents, billingServerEvents, CHECKOUT_EVENT_SOURCES, checkoutStatusParam } from "./events/billing";
export { onboardingEvents, onboardingClientEvents, onboardingServerEvents } from "./events/onboarding";
export { accountsEvents, accountsClientEvents, accountsServerEvents, CONNECTED_BOARD_STATES } from "./events/accounts";
export { importEvents, importServerEvents, IMPORT_EVENT_CODES, IMPORT_EVENT_PROVIDERS, IMPORT_EVENT_TRIGGERS } from "./events/import";
export {
  trainEvents,
  trainClientEvents,
  trainServerEvents,
  TRAIN_ITEM_KINDS,
  TRAIN_SESSION_KINDS,
  TRAIN_SESSION_SOURCES,
  TRAIN_GRADES,
  TRAIN_REPORT_REASONS,
  GAME_OVER_MODES,
  EXTRACT_SOURCES,
} from "./events/train";
export { homeEvents, homeClientEvents, HOME_VIEW_STATES } from "./events/home";
export {
  weaknessEvents,
  weaknessClientEvents,
  weaknessServerEvents,
  WEAKNESS_EVENT_STATUSES,
  WEAKNESS_LIST_MODES,
  WEAKNESS_ENTRIES,
  WEAKNESS_TABS,
  WEAKNESS_DEVICES,
  WEAKNESS_ZOOM_BUCKETS,
  WEAKNESS_RECOMPUTE_FROM,
  WEAKNESS_RECOMPUTE_RESULTS,
  WEAKNESS_PLAN_KINDS,
  WEAKNESS_DRILL_SURFACES,
  WEAKNESS_DRILL_ENTRIES,
  WEAKNESS_DRILL_RESULTS,
  WEAKNESS_EVENT_TRIGGERS,
} from "./events/weakness";
export {
  coachEvents,
  coachClientEvents,
  coachServerEvents,
  COACH_OPEN_SOURCES,
  COACH_STREAM_ERROR_CODES,
  COACH_TOOLS,
  COACH_TOOL_SOURCES,
  COACH_VERIFY_RULES,
} from "./events/coach";
export {
  learnEvents,
  learnClientEvents,
  learnServerEvents,
  LEARN_VISITORS,
  LEGEND_ENTRY_SOURCES,
  LESSON_FROM,
  LESSON_SLOTS,
  OPENING_SEARCH_KINDS,
  ECO_FAMILIES,
} from "./events/learn";
export { playEvents, playClientEvents, playServerEvents, ratingBucket, CODE_HASH } from "./events/play";
export { FORBIDDEN_PROPERTY_NAMES, PII_PATTERNS, findPii, type PiiFinding } from "./pii";

export const EVENTS = {
  ...shellEvents,
  ...systemEvents,
  ...gameEvents,
  ...reviewEvents,
  ...billingEvents,
  ...onboardingEvents,
  ...accountsEvents,
  ...importEvents,
  ...trainEvents,
  ...homeEvents,
  ...weaknessEvents,
  ...coachEvents,
  ...learnEvents,
  ...playEvents,
} as const;

export type Events = typeof EVENTS;
export type EventName = keyof Events;
export type EventProps<N extends EventName> = z.infer<Events[N]>;
export type ShellEventName = keyof typeof shellEvents;
export type SystemClientEventName = keyof typeof systemClientEvents;
export type SystemServerEventName = keyof typeof systemServerEvents;
export type GameClientEventName = keyof typeof gameClientEvents;
export type GameServerEventName = keyof typeof gameServerEvents;
export type GameSocketEventName = keyof typeof gameSocketEvents;
export type ReviewClientEventName = keyof typeof reviewClientEvents;
export type ReviewServerEventName = keyof typeof reviewServerEvents;
export type BillingClientEventName = keyof typeof billingClientEvents;
export type BillingServerEventName = keyof typeof billingServerEvents;
export type OnboardingClientEventName = keyof typeof onboardingClientEvents;
export type OnboardingServerEventName = keyof typeof onboardingServerEvents;
export type AccountsClientEventName = keyof typeof accountsClientEvents;
export type AccountsServerEventName = keyof typeof accountsServerEvents;
export type ImportServerEventName = keyof typeof importServerEvents;
export type TrainClientEventName = keyof typeof trainClientEvents | keyof typeof homeClientEvents;
export type TrainServerEventName = keyof typeof trainServerEvents;
export type WeaknessClientEventName = keyof typeof weaknessClientEvents;
export type WeaknessServerEventName = keyof typeof weaknessServerEvents;
export type CoachClientEventName = keyof typeof coachClientEvents;
export type CoachServerEventName = keyof typeof coachServerEvents;
export type LearnClientEventName = keyof typeof learnClientEvents;
export type LearnServerEventName = keyof typeof learnServerEvents;
export type PlayClientEventName = keyof typeof playClientEvents;
export type PlayServerEventName = keyof typeof playServerEvents;

/** Super properties PostHog adds to every event (set from NEXT_PUBLIC_APP_ENV). */
export const COMMON_PROPERTIES = z
  .object({ app_env: z.enum(["local", "dev", "test", "production"]) })
  .partial()
  .strict();

export const COMMON_PROPERTY_NAMES = Object.keys(COMMON_PROPERTIES.shape) as Array<
  keyof typeof COMMON_PROPERTIES.shape
>;

export function isEventName(name: string): name is EventName {
  return Object.prototype.hasOwnProperty.call(EVENTS, name);
}

/** Property names declared by an event's schema. */
export function declaredProperties(name: EventName): string[] {
  return Object.keys(EVENTS[name].shape);
}

export type ParseResult = { ok: true } | { ok: false; error: string };

/**
 * Validates one captured event against the registry. PostHog's own `$`-prefixed
 * properties and the common super properties are removed first; everything
 * else must match the event's strict schema exactly.
 */
export function parseEvent(name: string, props: Record<string, unknown> | null | undefined): ParseResult {
  if (!isEventName(name)) return { ok: false, error: `unregistered event "${name}"` };
  const own: Record<string, unknown> = {};
  const common: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props ?? {})) {
    if (key.startsWith("$")) continue;
    if ((COMMON_PROPERTY_NAMES as string[]).includes(key)) common[key] = value;
    else own[key] = value;
  }
  const commonResult = COMMON_PROPERTIES.safeParse(common);
  if (!commonResult.success) return { ok: false, error: `${name}: ${z.prettifyError(commonResult.error)}` };
  const result = EVENTS[name].safeParse(own);
  if (!result.success) return { ok: false, error: `${name}: ${z.prettifyError(result.error)}` };
  return { ok: true };
}
