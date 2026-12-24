// The endpoint registry (plan §7.3). One file per area; a later phase adds registry/<area>.ts and one import plus one
// spread line here (CF §7). Server and test code import the objects; client code imports types only.
import type { EndpointDef } from "../endpoint";
import { accountsEndpoints } from "./accounts";
import { activationEndpoints } from "./activation";
import { archiveEndpoints } from "./archive";
import { billingEndpoints } from "./billing";
import { catalogEndpoints } from "./catalog";
import { coachEndpoints } from "./coach";
import { gamesEndpoints } from "./games";
import { helpEndpoints } from "./help";
import { homeEndpoints } from "./home";
import { importEndpoints } from "./import";
import { learnEndpoints } from "./learn";
import { legalEndpoints } from "./legal";
import { meEndpoints } from "./me";
import { onboardingEndpoints } from "./onboarding";
import { playEndpoints } from "./play";
import { practiceEndpoints } from "./practice";
import { realtimeEndpoints } from "./realtime";
import { reportsEndpoints } from "./reports";
import { reviewEndpoints } from "./review";
import { shareEndpoints } from "./share";
import { systemEndpoints } from "./system";
import { trainEndpoints } from "./train";
import { webhookEndpoints } from "./webhooks";
// Phase 11 (phase-11 plan §7.1): search, return target, contact, consent, feedback, maintenance notice.
import { consentEndpoints } from "./consent";
import { contactEndpoints } from "./contact";
import { feedbackEndpoints } from "./feedback";
import { returnTargetEndpoints } from "./return-target";
import { searchEndpoints } from "./search";
import { systemNoticeEndpoints } from "./system-notice";
// Phase 10 (phase-10 plan §7.1): profiles, settings, notifications, account and membership.
import { accountEndpoints } from "./account";
// Phase 12 (phase-12 plan §7.2-§7.4): tournaments (player, internal) and the admin console.
import { adminEndpoints } from "./admin";
import { tournamentsEndpoints } from "./tournaments";

export { billingEndpoints, catalogEndpoints, gamesEndpoints, meEndpoints, realtimeEndpoints, systemEndpoints, webhookEndpoints };
export { reviewEndpoints };
export { archiveEndpoints, practiceEndpoints, shareEndpoints };
export { accountsEndpoints, activationEndpoints, importEndpoints, onboardingEndpoints };
export { helpEndpoints, legalEndpoints };
export { homeEndpoints, reportsEndpoints, trainEndpoints };
export { coachEndpoints };
export { learnEndpoints };
export { playEndpoints };
export { consentEndpoints, contactEndpoints, feedbackEndpoints, returnTargetEndpoints, searchEndpoints, systemNoticeEndpoints };
export { accountEndpoints };
export { adminEndpoints, tournamentsEndpoints };

/** Areas by name, as the OpenAPI generator tags them. Keys match the file names in this directory. */
export const REGISTRY_AREAS = {
  accounts: accountsEndpoints,
  activation: activationEndpoints,
  archive: archiveEndpoints,
  billing: billingEndpoints,
  catalog: catalogEndpoints,
  coach: coachEndpoints,
  games: gamesEndpoints,
  help: helpEndpoints,
  home: homeEndpoints,
  import: importEndpoints,
  learn: learnEndpoints,
  legal: legalEndpoints,
  me: meEndpoints,
  onboarding: onboardingEndpoints,
  play: playEndpoints,
  practice: practiceEndpoints,
  realtime: realtimeEndpoints,
  reports: reportsEndpoints,
  review: reviewEndpoints,
  share: shareEndpoints,
  system: systemEndpoints,
  train: trainEndpoints,
  webhooks: webhookEndpoints,
  consent: consentEndpoints,
  contact: contactEndpoints,
  feedback: feedbackEndpoints,
  "return-target": returnTargetEndpoints,
  search: searchEndpoints,
  "system-notice": systemNoticeEndpoints,
  account: accountEndpoints,
  admin: adminEndpoints,
  tournaments: tournamentsEndpoints,
} as const;

type AreaEntries = { [A in keyof typeof REGISTRY_AREAS]: (typeof REGISTRY_AREAS)[A][keyof (typeof REGISTRY_AREAS)[A]] };
export type HttpEndpoint = AreaEntries[keyof AreaEntries];
export type EndpointId = HttpEndpoint["id"];
export type EndpointById<I extends EndpointId> = Extract<HttpEndpoint, { id: I }>;

export const HTTP_ENDPOINTS: readonly HttpEndpoint[] = Object.values(REGISTRY_AREAS).flatMap(
  (area) => Object.values(area) as HttpEndpoint[],
);

const BY_ID = new Map<string, EndpointDef>(HTTP_ENDPOINTS.map((e) => [e.id, e]));

/** The entry for an id. Throws for an unknown id (a typo is a programming error). */
export function getEndpoint<I extends EndpointId>(id: I): EndpointById<I> {
  const entry = BY_ID.get(id);
  if (!entry) throw new Error(`Unknown endpoint id "${id}"`);
  return entry as EndpointById<I>;
}

/** The area name an entry is declared in. */
export function areaOf(id: string): keyof typeof REGISTRY_AREAS | undefined {
  for (const [area, entries] of Object.entries(REGISTRY_AREAS)) {
    if (Object.values(entries).some((e: EndpointDef) => e.id === id)) return area as keyof typeof REGISTRY_AREAS;
  }
  return undefined;
}
