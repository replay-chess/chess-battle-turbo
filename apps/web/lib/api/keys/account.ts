// Account domains: public player profiles, the own profile tabs, usernames, push subscriptions, data export and
// deletion (P10, phase-10 plan §5.1), linked accounts and imports (P4), notifications.
// Viewer-scoped keys carry no user id; player keys use the case-insensitive `usernameKey` (D10).
import type { Pool } from "@repo/contracts/http/players";
import { norm } from "./norm";

/** The profile Games tab's filters (PLY-3 / G1 query fields, as the URL holds them). */
export type PlayerGamesFilter = {
  result?: "win" | "loss" | "draw";
  /** csv of replay, chesscom, lichess (own tab only; PLY-3 is Replay games only). */
  src?: string;
  legend?: boolean;
  q?: string;
  pool?: Pool;
};

const key = (u: string) => u.toLowerCase();

export const accountKeys = {
  players: {
    all: () => ["players"] as const,
    /** PLY-1 `GET /api/players/{u}`: header + overview, the public body (CDN 60 s). */
    public: (u: string) => ["players", key(u)] as const,
    /** PLY-7 `GET /api/players/{u}/me`: relation, blocked, canChallenge, presence ticket, h2h (`no-store`). */
    viewer: (u: string) => ["players", key(u), "me"] as const,
    /** PLY-2. */
    ratingHistory: (u: string, pool: Pool) => ["players", key(u), "ratings", pool] as const,
    /** PLY-3 (infinite). */
    games: (u: string, f: PlayerGamesFilter) => ["players", key(u), "games", norm(f)] as const,
    /** PLY-4. */
    stats: (u: string, pool: Pool) => ["players", key(u), "stats", pool] as const,
    /** PLY-5. */
    milestones: (u: string) => ["players", key(u), "milestones"] as const,
    /** PLY-6 (`public`) and PLY-8 (`member`). */
    search: (q: string, scope: "public" | "member") => ["players", "search", scope, q] as const,
  },
  /** The own profile tabs (all sources, private allowed: ME-19…21). */
  mine: {
    all: () => ["mine"] as const,
    ratingHistory: (pool: Pool) => ["mine", "ratings", pool] as const,
    stats: (pool: Pool) => ["mine", "stats", pool] as const,
    milestones: () => ["mine", "milestones"] as const,
  },
  /** ME-6a `GET /api/me/profile` (the edit form; seeded by the RSC). */
  profile: {
    mine: () => ["profile", "mine"] as const,
  },
  /** SYS-7 `GET /api/usernames/availability?u=`. */
  usernames: {
    availability: (u: string) => ["usernames", "availability", key(u)] as const,
  },
  /** ME-9a `GET /api/me/push-subscriptions`. */
  push: {
    subscriptions: () => ["push", "subscriptions"] as const,
  },
  /** Settings › Account: ME-13b export status and ME-14 deletion preview. */
  account: {
    all: () => ["account"] as const,
    exportStatus: () => ["account", "export"] as const,
    deletionPreview: () => ["account", "deletion-preview"] as const,
  },
  accounts: () => ["accounts"] as const,
  imports: () => ["imports"] as const,
  notifications: () => ["notifications"] as const,
};
