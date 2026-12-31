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
import { catalogSlugKeys } from "./catalog-slug";
import { accountsClientEvents, accountsEvents, accountsServerEvents } from "./events/accounts";
import { billingClientEvents, billingEvents, billingServerEvents } from "./events/billing";
import { coachClientEvents, coachEvents, coachServerEvents } from "./events/coach";
import { gameClientEvents, gameEvents, gameServerEvents, gameSocketEvents } from "./events/game";
import { homeClientEvents, homeEvents, homeServerEvents } from "./events/home";
import { importEvents, importServerEvents } from "./events/import";
import { learnClientEvents, learnEvents, learnServerEvents } from "./events/learn";
import { onboardingClientEvents, onboardingEvents, onboardingServerEvents } from "./events/onboarding";
import { playClientEvents, playEvents, playServerEvents } from "./events/play";
import { reviewClientEvents, reviewEvents, reviewServerEvents } from "./events/review";
import { shellEvents } from "./events/shell";
import { systemClientEvents, systemEvents, systemServerEvents } from "./events/system";
import { trainClientEvents, trainEvents, trainServerEvents } from "./events/train";
import { weaknessClientEvents, weaknessEvents, weaknessServerEvents } from "./events/weakness";
// Phase 11 (phase-11 plan §10.1): one file per area; each area file belongs to the package that builds its screens.
import { authClientEvents, authEvents, authServerEvents } from "./events/auth";
import { consentClientEvents, consentEvents } from "./events/consent";
import { errorsClientEvents, errorsEvents } from "./events/errors";
import { landingClientEvents, landingEvents } from "./events/landing";
import { maintenanceClientEvents, maintenanceEvents } from "./events/maintenance";
import { marketingClientEvents, marketingEvents, marketingServerEvents } from "./events/marketing";
import { offlineClientEvents, offlineEvents } from "./events/offline";
import { pricingClientEvents, pricingEvents } from "./events/pricing";
import { pwaClientEvents, pwaEvents } from "./events/pwa";
// Phase 10 (phase-10 plan §10.1): profile, settings, notifications, account and membership.
import { accountClientEvents, accountEvents, accountServerEvents } from "./events/account";
// Phase 12 (phase-12 plan §10.1): tournaments and the arena, the admin console.
import { adminClientEvents, adminEvents, adminServerEvents } from "./events/admin";
import { tournamentsClientEvents, tournamentsEvents, tournamentsServerEvents } from "./events/tournaments";
// Phase 13 (phase-13 plan §10.1): the launch cutover.
import { launchClientEvents, launchEvents } from "./events/launch";

export { shellEvents, DESTINATION_KEYS, NAV_SURFACES, ACCOUNT_ACTIONS } from "./events/shell";
export { systemEvents, systemClientEvents, systemServerEvents } from "./events/system";
export { gameEvents, gameClientEvents, gameServerEvents, gameSocketEvents, GAME_OVER_CTAS, END_METHODS, GAME_PHASES } from "./events/game";
export { reviewEvents, reviewClientEvents, reviewServerEvents, bucket10, countBucketOf, COUNT_BUCKETS } from "./events/review";
export {
  billingEvents,
  billingClientEvents,
  billingServerEvents,
  CHECKOUT_EVENT_SOURCES,
  checkoutStatusParam,
  PERSON_MEMBER_STATES,
  PERSON_PLANS,
  PERSON_PLAN_INTERVALS,
} from "./events/billing";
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
export { homeEvents, homeClientEvents, homeServerEvents, HOME_VIEW_STATES } from "./events/home";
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
  COACH_MEMBER_STATES,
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
export { playEvents, playClientEvents, playServerEvents, ratingBucket, ratingBand, CODE_HASH, QUEUE_LEFT_OUTCOMES } from "./events/play";
export { landingEvents, landingClientEvents, LANDING_CTAS, LANDING_SECTIONS } from "./events/landing";
export {
  pricingEvents,
  pricingClientEvents,
  PRICING_STATES,
  PRICING_BANNERS,
  PRICING_PLANS,
  DESTINATION_KINDS,
  RENEW_SHEET_FROM,
  RENEW_OPTIONS,
  RENEW_DISMISS_METHODS,
} from "./events/pricing";
export { marketingEvents, marketingClientEvents, marketingServerEvents, BLOG_READ_DEPTHS, HELP_CONTACT_FROM, CONTACT_TOPIC_PARAMS, CONTACT_EVENT_TOPICS, CONTACT_DELIVERIES } from "./events/marketing";
export {
  authEvents,
  authClientEvents,
  authServerEvents,
  AUTH_METHODS,
  AUTH_FORMS,
  UTM_VALUE,
  REFERRER_DOMAIN,
  OAUTH_PROVIDERS,
  SIGNUP_SOURCE_KINDS,
  SIGNUP_PLANS,
  VERIFY_FAILURES,
  AUTH_TARGET_KINDS,
} from "./events/auth";
export { errorsEvents, errorsClientEvents, ERROR_404_VARIANTS, ERROR_500_BOUNDARIES, ERROR_SEARCH_TYPES } from "./events/errors";
export { offlineEvents, offlineClientEvents, OFFLINE_ITEM_KINDS, OFFLINE_MS_BUCKETS, offlineMsBucket } from "./events/offline";
export {
  maintenanceEvents,
  maintenanceClientEvents,
  MAINTENANCE_MODES,
  MAINTENANCE_AREAS,
  MAINTENANCE_OFFLINE_KINDS,
  MAINTENANCE_REFUSED_ACTIONS,
} from "./events/maintenance";
export { consentEvents, consentClientEvents, CONSENT_METHODS, CONSENT_SOURCES, CONSENT_SETTINGS_FROM } from "./events/consent";
export {
  pwaEvents,
  pwaClientEvents,
  PWA_PLATFORMS,
  PWA_PROMPT_TRIGGERS,
  PWA_INSTALL_OUTCOMES,
  PWA_UPDATE_SOURCES,
  PWA_WAITED_MS_BUCKETS,
} from "./events/pwa";
export {
  accountEvents,
  accountClientEvents,
  accountServerEvents,
  ACCOUNT_DEVICES,
  ACCOUNT_MEMBER_STATES,
  PROFILE_MODES,
  PROFILE_TABS,
  PROFILE_POOLS,
  PROFILE_EDIT_FIELDS,
  SETTINGS_SECTIONS,
  NOTIFY_CHANNEL_KEYS,
  NOTIF_ENTRIES,
  MEMBERSHIP_ACTIONS,
  CANCEL_REASONS,
  CANCEL_STEPS,
  SOUND_TESTS,
} from "./events/account";
export {
  tournamentsEvents,
  tournamentsClientEvents,
  tournamentsServerEvents,
  TOURNAMENT_EVENT_PHASES,
  TOURNAMENT_EVENT_TABS,
  TOURNAMENT_EVENT_JOIN_STATES,
  ARENA_SEARCH_ENDED_REASONS,
  TOURNAMENT_EVENT_CANCEL_REASONS,
  TOURNAMENT_CTAS,
  TOURNAMENT_JOIN_FROM,
  TOURNAMENT_JOIN_FAILURES,
  TOURNAMENT_STARTED_BY,
} from "./events/tournaments";
export { adminEvents, adminClientEvents, adminServerEvents, ADMIN_ACTIONS, ADMIN_ENTITIES, ADMIN_QUICK_ACTIONS, ADMIN_FEN_RULES } from "./events/admin";
export { launchEvents, launchClientEvents, LEGACY_CACHE_COUNT_MAX, LEGACY_KEY_COUNT_MAX } from "./events/launch";
export { FORBIDDEN_PROPERTY_NAMES, PII_PATTERNS, findPii, type PiiFinding } from "./pii";
export { CATALOG_SLUG, catalogSlug, catalogSlugKeys, slugOf } from "./catalog-slug";
export { CONSENT_EXEMPT, CONSENT_EXEMPT_REGISTRIES, isConsentExempt } from "./consent-exempt";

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
  ...landingEvents,
  ...pricingEvents,
  ...marketingEvents,
  ...authEvents,
  ...errorsEvents,
  ...offlineEvents,
  ...maintenanceEvents,
  ...consentEvents,
  ...pwaEvents,
  ...accountEvents,
  ...tournamentsEvents,
  ...adminEvents,
  ...launchEvents,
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
export type HomeServerEventName = keyof typeof homeServerEvents;
export type MarketingServerEventName = keyof typeof marketingServerEvents;
export type WeaknessClientEventName = keyof typeof weaknessClientEvents;
export type WeaknessServerEventName = keyof typeof weaknessServerEvents;
export type CoachClientEventName = keyof typeof coachClientEvents;
export type CoachServerEventName = keyof typeof coachServerEvents;
export type LearnClientEventName = keyof typeof learnClientEvents;
export type LearnServerEventName = keyof typeof learnServerEvents;
export type PlayClientEventName = keyof typeof playClientEvents;
export type PlayServerEventName = keyof typeof playServerEvents;
export type LandingClientEventName = keyof typeof landingClientEvents;
export type PricingClientEventName = keyof typeof pricingClientEvents;
export type MarketingClientEventName = keyof typeof marketingClientEvents;
export type AuthClientEventName = keyof typeof authClientEvents;
export type AuthServerEventName = keyof typeof authServerEvents;
export type ErrorsClientEventName = keyof typeof errorsClientEvents;
export type OfflineClientEventName = keyof typeof offlineClientEvents;
export type MaintenanceClientEventName = keyof typeof maintenanceClientEvents;
export type ConsentClientEventName = keyof typeof consentClientEvents;
export type PwaClientEventName = keyof typeof pwaClientEvents;
export type AccountClientEventName = keyof typeof accountClientEvents;
export type AccountServerEventName = keyof typeof accountServerEvents;
export type TournamentsClientEventName = keyof typeof tournamentsClientEvents;
export type TournamentsServerEventName = keyof typeof tournamentsServerEvents;
export type AdminClientEventName = keyof typeof adminClientEvents;
export type AdminServerEventName = keyof typeof adminServerEvents;
export type LaunchClientEventName = keyof typeof launchClientEvents;
/** Every P11 client event (the consent-gated `track()` of lib/analytics/track.ts, WP-G). */
export type P11ClientEventName =
  | LandingClientEventName
  | PricingClientEventName
  | MarketingClientEventName
  | AuthClientEventName
  | ErrorsClientEventName
  | OfflineClientEventName
  | MaintenanceClientEventName
  | ConsentClientEventName
  | PwaClientEventName
  | LaunchClientEventName;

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

const slugKeyCache = new Map<string, ReadonlySet<string>>();
/** The properties an event declares as published-catalogue slugs (`catalogSlug`); empty for an unknown event. */
export function catalogSlugKeysOf(name: string): ReadonlySet<string> {
  let keys = slugKeyCache.get(name);
  if (!keys) {
    keys = new Set(isEventName(name) ? catalogSlugKeys(EVENTS[name]) : []);
    slugKeyCache.set(name, keys);
  }
  return keys;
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
