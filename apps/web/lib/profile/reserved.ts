// Reserved usernames (phase-10 plan §8.6): route names, roles, the brand, and words that would let a handle pass for
// the site itself. Matched on the lower-case key, exactly or by prefix. Server data: the client learns `reserved` from
// the availability lookup (CT/http/profile.rules.ts keeps the form zod-free and list-free).

/** Exact keys nobody can hold. */
export const RESERVED_USERNAMES: ReadonlySet<string> = new Set([
  "admin",
  "administrator",
  "api",
  "app",
  "settings",
  "profile",
  "play",
  "train",
  "review",
  "learn",
  "legends",
  "openings",
  "tournaments",
  "tournament",
  "home",
  "help",
  "support",
  "contact",
  "pricing",
  "blog",
  "about",
  "terms",
  "privacy",
  "login",
  "signin",
  "signup",
  "sign_in",
  "sign_up",
  "logout",
  "me",
  "u",
  "p",
  "null",
  "undefined",
  "root",
  "system",
  "deleted",
  "replaychess",
  "replay_chess",
  "playchess",
  "chess",
  "moderator",
  "mod",
  "staff",
  "official",
]);

/** Key prefixes nobody can hold (`admin_x`, `replaychess_team`, `support_bot`). */
export const RESERVED_PREFIXES: readonly string[] = ["admin_", "replaychess_", "support_"];

/** Is this key (lower case) reserved, exactly or by prefix? */
export function isReservedKey(key: string): boolean {
  const k = key.toLowerCase();
  return RESERVED_USERNAMES.has(k) || RESERVED_PREFIXES.some((p) => k.startsWith(p));
}
