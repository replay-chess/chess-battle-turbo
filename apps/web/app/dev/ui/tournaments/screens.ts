// The demo route's screens and states (phase-12 plan §4.16): the boards' enums plus the plan's variants (§4.1-4.8).
// A module of its own: a Next.js page file may export only the page's own fields.
import { ARENA_VIEW_STATES, JOIN_VIEW_STATES, LIST_VIEW_STATES, LOBBY_VIEW_STATES, RESULTS_VIEW_STATES } from "@/features/tournaments/derive";

export const TOURNAMENT_DEMO_SCREENS = {
  list: [...LIST_VIEW_STATES],
  join: [...JOIN_VIEW_STATES],
  lobby: [...LOBBY_VIEW_STATES, "upcoming", "delayed"],
  live: [...ARENA_VIEW_STATES, "maintenance", "offline", "closed", "banner_moved", "stress"],
  results: [...RESULTS_VIEW_STATES, "pending"],
} as const;

export type Screen = keyof typeof TOURNAMENT_DEMO_SCREENS;
