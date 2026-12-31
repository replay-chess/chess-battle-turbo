// Return paths and return targets (phase-11 plan §8.2, §8.3, §11 "Open redirect", D23; owner WP-C).
//
// Every `redirect_url`, `returnPath` and `?next` goes through `safeReturnPath()` on the server and the client: a
// same-origin app path on the allow-list, or `null` (unsafe values are dropped silently, never echoed). The billing
// return URLs (lib/billing/return-url.ts) and the session-expiry helper (components/system/session-guard.ts) share the
// safety core `parseAppPath()`; their own allow-lists stay theirs.
//
// `resolveReturnTargetWith()` describes the page a visitor returns to (the auth aside, the pricing banner, checkout
// activation). Only public catalogue rows are looked up; private resources (`/game/<ref>`, `/review/<ref>`,
// tournaments) get fixed `page` labels with no lookup and no FEN, so the public, CDN-cached GET /api/return-target can
// never reveal whether something private exists (api-perf AP-29). The server binding to the catalogue loaders is
// ./return-target.server.ts; this file stays pure and client-safe (no zod, no Prisma).
import type { ReturnTarget, ReturnTargetVerb } from "@repo/contracts/http/return-target";

/** The longest return path accepted (plan §8.2 rule 1). */
export const RETURN_PATH_MAX = 512;

/**
 * Where a return may go (plan §8.2 rule 4), matched at a segment boundary (`/play` and `/play/x`, never `/playground`).
 * The plan's list plus today's routes that the plan names differently (the code wins): `/position/<ref>` (a legend
 * position), `/practice`, `/analysis`, `/tournament`, `/join-tournament`. `/@<handle>` is matched separately. Never
 * `/api`, `/sign-in`, `/sign-up`, `/reset-password`, `/sso-callback`, `/dev`, `/admin` (not listed, so refused).
 */
export const RETURN_PATH_PREFIXES: readonly string[] = [
  "/home",
  "/play",
  "/queue",
  "/game",
  "/review",
  "/games",
  "/train",
  "/learn",
  "/legends",
  "/openings",
  "/profile",
  "/u",
  "/settings",
  "/tournaments",
  "/t",
  "/join",
  "/s",
  "/r",
  "/p",
  "/challenge",
  "/coach",
  "/pricing",
  "/onboarding",
  "/checkout",
  "/help",
  "/blog",
  "/position",
  "/practice",
  "/analysis",
  "/tournament",
  "/join-tournament",
];

/** Query parameters a return path never carries on (plan §8.2 rule 5; no nesting of redirect_url). */
export const STRIPPED_RETURN_PARAMS: readonly string[] = ["checkout", "status", "subscription_id", "email", "redirect_url"];

const SENTINEL = "https://rc.invalid";
/** Any ASCII control character (U+0000–U+001F, U+007F). */
const hasControl = (s: string) => [...s].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f);
const HANDLE_SEGMENT = /^@[A-Za-z0-9_-]{1,40}$/;

/**
 * The safety core (plan §8.2 rules 1–3), without the allow-list: a same-origin app path as a URL on a sentinel origin,
 * or null. Rejects: not a string, empty or longer than 512; a value that does not decode, or that still holds a
 * percent-escape after one decode (double encoding); control characters (raw or decoded); a backslash; literal
 * whitespace; a path that does not start with exactly one `/`; `:` or a stray `@` in the first segment (`/@handle` is
 * fine, `/@evil.com` is not); anything that leaves the sentinel origin once resolved; `//` in the resolved path.
 */
export function parseAppPath(raw: unknown): URL | null {
  if (typeof raw !== "string" || raw.length < 1 || raw.length > RETURN_PATH_MAX) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (/%[0-9a-f]{2}/i.test(decoded)) return null;
  if (hasControl(raw) || hasControl(decoded)) return null;
  if (raw.includes("\\") || decoded.includes("\\")) return null;
  if (/\s/.test(raw)) return null;
  const pathPart = decoded.split(/[?#]/, 1)[0] ?? "";
  if (!pathPart.startsWith("/") || pathPart.startsWith("//") || /\s/.test(pathPart)) return null;
  const first = pathPart.slice(1).split("/", 1)[0] ?? "";
  if (first.includes(":")) return null;
  if (first.includes("@") && !HANDLE_SEGMENT.test(first)) return null;
  let url: URL;
  try {
    url = new URL(raw, SENTINEL);
  } catch {
    return null;
  }
  if (url.origin !== SENTINEL || url.pathname.includes("//")) return null;
  return url;
}

/** True when `pathname` sits under one of `prefixes` at a segment boundary. */
export function underPrefix(pathname: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

function allowed(pathname: string): boolean {
  if (underPrefix(pathname, RETURN_PATH_PREFIXES)) return true;
  const first = pathname.slice(1).split("/", 1)[0] ?? "";
  return HANDLE_SEGMENT.test(first);
}

/**
 * A safe return path (`pathname + search + hash`) or null (plan §8.2): the safety core, the allow-list, and the
 * stripped parameters (`checkout`, `status`, `subscription_id`, `email`, `redirect_url`).
 */
export function safeReturnPath(raw: unknown): string | null {
  const url = parseAppPath(raw);
  if (!url || !allowed(url.pathname)) return null;
  // Only a path that carries a stripped parameter is re-serialised (URLSearchParams writes spaces as `+`).
  if (STRIPPED_RETURN_PARAMS.some((name) => url.searchParams.has(name))) {
    for (const name of STRIPPED_RETURN_PARAMS) url.searchParams.delete(name);
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * `redirect_url` as it reaches the auth pages: a path the app wrote, or the absolute URL Clerk's middleware writes
 * (`redirectToSignIn({ returnBackUrl })` always resolves it: `http://<host>/play/legend/…`, plan §5.3 "Sign-in with a
 * return target"). An absolute http(s) URL counts only when its host is the request's own `host`; it is reduced to its
 * path and then goes through safeReturnPath() like any other value. Any other origin (or no `host`) → null.
 */
export function returnPathFromParam(raw: unknown, host: string | null | undefined): string | null {
  if (typeof raw !== "string" || !/^https?:\/\//i.test(raw)) return safeReturnPath(raw);
  if (!host) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.host.toLowerCase() !== host.toLowerCase() || url.username || url.password) return null;
  return safeReturnPath(`${url.pathname}${url.search}${url.hash}`);
}

/** The pathname a return target is resolved for (and the CDN key): query and hash dropped. */
export function returnTargetPath(raw: string): string {
  return raw.split(/[?#]/, 1)[0] ?? "";
}

// ── Return targets (plan §8.3, D23) ─────────────────────────────────────────────────────────────────────────────────

/** The aside's default board: Kasparov vs Topalov, Wijk aan Zee 1999, White to move after 23…Qd6 (plan §8.3). */
export const DEFAULT_RETURN_BOARD = {
  fen: "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24",
  label: "Kasparov vs Topalov",
  detail: "Wijk aan Zee 1999 · White to move after 23…Qd6",
  /** iPad: the eyebrow and the caption below the title (V3iPadSignIn). */
  eyebrow: "Wijk aan Zee · 1999",
  caption: "White to move after 23…Qd6.",
  a11y: "Kasparov vs Topalov 1999, after 23…Qd6. White to move.",
  orientation: "white" as const,
} as const;

/** What the resolver needs from the catalogue (P8's loaders through the P11 adapter; mocked in unit tests). */
export type ReturnTargetLoaders = {
  position(slugOrRef: string): Promise<{
    white: string;
    black: string;
    event: string | null;
    year: number | null;
    fen: string;
    sideToMove: "w" | "b";
    /** "23…Qd6", or null when unknown. */
    lastMove: string | null;
  } | null>;
  legend(slugOrRef: string): Promise<{ name: string } | null>;
  opening(slugOrRef: string): Promise<{ eco: string; name: string; fen: string; userColor: "w" | "b" } | null>;
};

/** Fixed labels for app pages (no lookup). Longest prefixes first. */
const PAGE_LABELS: readonly { prefix: string; label: string }[] = [
  { prefix: "/train/bank", label: "your Mistake Bank" },
  { prefix: "/train/weakness", label: "your Weakness Profile" },
  { prefix: "/train/puzzles", label: "your puzzles" },
  { prefix: "/train", label: "Today's training" },
  { prefix: "/home", label: "Home" },
  { prefix: "/games", label: "your games" },
  { prefix: "/settings", label: "Settings" },
  { prefix: "/pricing", label: "Pricing" },
  { prefix: "/play", label: "Play" },
  { prefix: "/queue", label: "Play" },
  { prefix: "/legends", label: "Legends" },
  { prefix: "/openings", label: "Openings" },
  { prefix: "/learn", label: "Learn" },
  { prefix: "/practice", label: "Practice" },
  { prefix: "/profile", label: "your profile" },
  { prefix: "/onboarding", label: "your setup" },
];

const SEGMENT = /^[A-Za-z0-9_-]{1,120}$/;

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

const sideName = (side: "w" | "b") => (side === "w" ? "White" : "Black");
const orientationOf = (side: "w" | "b"): "white" | "black" => (side === "w" ? "white" : "black");

function page(label: string, verb: ReturnTargetVerb = "open"): ReturnTarget {
  return { kind: "page", verb, label };
}

/**
 * The target for a return path (plan §8.3): the caller passes a path that already passed `safeReturnPath()`; the
 * query and hash are ignored. Private resources never reach a loader. Unknown slugs and unlisted paths → null (204).
 */
export async function resolveReturnTargetWith(rawPath: string, loaders: ReturnTargetLoaders): Promise<ReturnTarget | null> {
  const path = returnTargetPath(rawPath).replace(/\/+$/, "") || "/";
  const seg = path.split("/").slice(1);

  // Private resources: fixed labels, no lookup, no FEN (D23).
  if ((seg[0] === "game" || seg[0] === "review") && seg.length === 2) return page("your game", seg[0] === "review" ? "review" : "open");
  if ((seg[0] === "t" || seg[0] === "tournament" || seg[0] === "tournaments" || seg[0] === "join-tournament") && seg.length >= 2) {
    return page("a tournament", "join");
  }
  // P9's public challenge / share previews are not in this base (interface check §2): null until P9 adds them.
  if (seg[0] === "join" || seg[0] === "s" || seg[0] === "challenge") return null;

  // Public catalogue rows (the P8 loaders, cached).
  const positionSlug =
    seg[0] === "play" && seg[1] === "legend" && seg.length === 3
      ? seg[2]
      : seg[0] === "legends" && seg[1] === "positions" && seg.length === 3
        ? seg[2]
        : seg[0] === "position" && seg.length === 2
          ? seg[1]
          : null;
  if (positionSlug != null) {
    if (!SEGMENT.test(positionSlug)) return null;
    const p = await loaders.position(positionSlug);
    if (!p) return null;
    const where = [p.event, p.year].filter((v) => v != null && v !== "").join(" ");
    const move = p.lastMove ? `${sideName(p.sideToMove)} to move after ${p.lastMove}` : `${sideName(p.sideToMove)} to move`;
    return {
      kind: "legend_position",
      verb: "play",
      label: clip(`${p.white} vs ${p.black}`, 80),
      detail: clip(where ? `${where} · ${move}` : move, 120),
      fen: p.fen,
      orientation: orientationOf(p.sideToMove),
    };
  }
  if (seg[0] === "legends" && seg.length === 2) {
    if (!SEGMENT.test(seg[1]!)) return null;
    const legend = await loaders.legend(seg[1]!);
    return legend ? { kind: "legend", verb: "open", label: clip(legend.name, 80) } : null;
  }
  if (seg[0] === "openings" && seg.length === 2) {
    if (!SEGMENT.test(seg[1]!)) return null;
    const o = await loaders.opening(seg[1]!);
    return o
      ? { kind: "opening", verb: "open", label: clip(`${o.eco} ${o.name}`, 80), fen: o.fen, orientation: orientationOf(o.userColor) }
      : null;
  }

  // App pages: a static map.
  const hit = PAGE_LABELS.find(({ prefix }) => path === prefix || path.startsWith(`${prefix}/`));
  return hit ? page(hit.label) : null;
}

const VERB_LEAD: Record<ReturnTargetVerb, string> = {
  play: "Sign in to play",
  open: "Sign in to open",
  review: "Sign in to see",
  join: "Sign in to join",
};

/** The return banner's sentence in three parts, for `{lead} <strong>{label}</strong>{tail}` (plan §8.3). */
export function returnBannerParts(target: Pick<ReturnTarget, "verb" | "label">): { lead: string; label: string; tail: string } {
  return { lead: VERB_LEAD[target.verb], label: target.label, tail: ". You'll come back to it after." };
}
