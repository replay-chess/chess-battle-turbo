// Overlay arbitration (phase-11 plan §8.6, §5.1 "Overlay kinds"; sys §2.7; interface check §1 row `lib/overlays/store.ts`:
// P1 had no overlay store, so P11 creates it). Owner WP0-SHELL; the prompts (consent WP-G, install WP-H, update WP-E,
// renew sheet WP-A/P7) ask it whether, and how, they may show.
//
// One plain Zustand store per tab (no provider), so the root layout's ConsentRoot and the `(app)` prompts share it.
// A prompt calls `request(kind)` when it wants to show, `release(kind)` when it is done (answered, dismissed,
// applied), and renders according to `presentationOf(kind)`:
//   "shown"    render normally (a card, sheet, bar or dialog);
//   "chip"     render the compact in-game chip instead (board routes);
//   "deferred" wanted, but not now: keep the request, render nothing, show when the presentation changes;
//   "idle"     not requested.
// `session_expired` is a read-only mirror of the session guard's modal (components/system/session-guard.ts): the
// OverlayHost copies it in, so the other prompts step aside while it is open.
//
// The §8.6 table (priority: kind · on immersive routes · while another prompt is open):
//   1   session_expired      chip in game              pre-empts everything
//   2   maintenance_restart  chip only (P2's chip)     coexists with every prompt
//   2.5 renew_sheet          chip in game              pre-empts 4–7 while shown as a sheet
//   4   cookie_consent       phones/iPad P: deferred;  blocks 6–7 until answered
//                            desktop/iPad L: in-flow bar
//   6   pwa_install          never                     never with another prompt shown
//   7   pwa_update           chip in game              coexists, except the blocks above
// Immersive = the board routes, matched by path (interface check R0.4: there is no `(app)/(immersive)` group).
import { create } from "zustand";

export type OverlayKind =
  | "session_expired"
  | "maintenance_restart"
  | "renew_sheet"
  | "cookie_consent"
  | "pwa_install"
  | "pwa_update";

export type OverlayPresentation = "shown" | "chip" | "deferred" | "idle";

/** Lower is more important (§8.6). */
export const OVERLAY_PRIORITY: Readonly<Record<OverlayKind, number>> = {
  session_expired: 1,
  maintenance_restart: 2,
  renew_sheet: 2.5,
  cookie_consent: 4,
  pwa_install: 6,
  pwa_update: 7,
};

export const OVERLAY_KINDS = Object.keys(OVERLAY_PRIORITY) as OverlayKind[];

/** What a requester may attach (e.g. the renew sheet's `{ from, paymentFirst }`); opaque to the store. */
export type OverlayPayload = Readonly<Record<string, unknown>>;

export type OverlayRequest = { kind: OverlayKind; payload: OverlayPayload | null; at: number };

export type OverlayContext = {
  /** The current pathname (the OverlayHost keeps it in step with the router). */
  pathname: string;
  /** Phones and iPad portrait (narrower than the 1100 px layout breakpoint). */
  compact: boolean;
  /** A short screen (SHORT_QUERY: under 620 CSS px tall, e.g. a phone at 150 % zoom). */
  short?: boolean;
};

/** A screen too short for the cookie card and a page's board at once (review round 3). */
export const SHORT_QUERY = "(max-height: 619.98px)";

/**
 * Pages whose first screen holds a board without being a board route (Home's continue board, the Train hub's cards):
 * on a short compact screen the card cannot sit beside the board, so it waits for the next page (review round 3:
 * the card covered Home's board on phones at 150 % zoom).
 */
const BOARD_FIRST_SCREEN = [/^\/home$/, /^\/train$/];

export function holdsBoardOnFirstScreen(pathname: string): boolean {
  const p = pathname.split(/[?#]/)[0] ?? "";
  return BOARD_FIRST_SCREEN.some((re) => re.test(p));
}

/**
 * Board routes where the screen belongs to the board (§8.6 "Immersive"): the game, the review, the bank session, the
 * puzzles, lessons, practice and the queue. Matched by path (R0.4).
 */
const IMMERSIVE = [
  /^\/game(\/|$)/,
  /^\/review\/[^/]+/,
  /^\/train\/bank\/session(\/|$)/,
  /^\/train\/puzzles(\/|$)/,
  /^\/learn\/lessons\/[^/]+/,
  /^\/practice(\/|$)/,
  /^\/queue(\/|$)/,
  /^\/play\/online(\/|$)/,
];

export function isImmersivePath(pathname: string): boolean {
  const p = pathname.split(/[?#]/)[0] ?? "";
  return IMMERSIVE.some((re) => re.test(p));
}

/**
 * The presentation of every kind for a set of open requests (pure; the §8.6 table). Exported for tests and for
 * renderers that need the whole picture.
 */
export function resolvePresentations(
  requests: Partial<Record<OverlayKind, OverlayRequest>>,
  ctx: OverlayContext,
): Record<OverlayKind, OverlayPresentation> {
  const immersive = isImmersivePath(ctx.pathname);
  const out = Object.fromEntries(OVERLAY_KINDS.map((k) => [k, "idle"])) as Record<OverlayKind, OverlayPresentation>;
  const wants = (k: OverlayKind) => Boolean(requests[k]);

  // 1. The session modal (mirror) pre-empts everything: in a game the guard holds it back as a chip.
  if (wants("session_expired")) {
    out.session_expired = immersive ? "chip" : "shown";
    for (const k of OVERLAY_KINDS) if (k !== "session_expired" && wants(k)) out[k] = "deferred";
    return out;
  }

  // 2. P2's restart chip: a chip wherever it is asked for, beside any prompt.
  if (wants("maintenance_restart")) out.maintenance_restart = "chip";

  // 2.5 The renew sheet: in a game only the chip ("renew after this game"); elsewhere the sheet, which pre-empts 4–7.
  let sheetOpen = false;
  if (wants("renew_sheet")) {
    out.renew_sheet = immersive ? "chip" : "shown";
    sheetOpen = !immersive;
  }

  // 4. Cookie consent: never over a board on phones/iPad portrait; an in-flow bar is fine on desktop/iPad landscape.
  //    While unanswered it blocks the install and update prompts.
  const consentPending = wants("cookie_consent");
  //    On a short compact screen it also waits on a page whose first screen holds a board (Home, the Train hub).
  const boardInTheWay = ctx.compact && (immersive || (ctx.short === true && holdsBoardOnFirstScreen(ctx.pathname)));
  if (consentPending) out.cookie_consent = sheetOpen || boardInTheWay ? "deferred" : "shown";

  // 7. The update prompt: the card, or the in-game chip; it waits for the sheet and for an unanswered consent.
  if (wants("pwa_update")) out.pwa_update = sheetOpen || consentPending ? "deferred" : immersive ? "chip" : "shown";

  // 6. The install prompt: never on a board route and never beside another prompt that is shown.
  if (wants("pwa_install")) {
    const anotherShown = (["renew_sheet", "cookie_consent", "pwa_update"] as const).some((k) => out[k] === "shown");
    out.pwa_install = immersive || sheetOpen || consentPending || anotherShown ? "deferred" : "shown";
  }
  return out;
}

export type OverlayState = {
  requests: Partial<Record<OverlayKind, OverlayRequest>>;
  context: OverlayContext;
  /** Asks to show `kind` (idempotent; a second request replaces the payload and keeps the first time). */
  request: (kind: OverlayKind, payload?: OverlayPayload | null) => void;
  /** The prompt is done (answered, dismissed, applied): drops the request. */
  release: (kind: OverlayKind) => void;
  /** The OverlayHost keeps the route and the viewport class current. */
  setContext: (patch: Partial<OverlayContext>) => void;
};

const INITIAL_CONTEXT: OverlayContext = { pathname: "/", compact: false };

export const useOverlayStore = create<OverlayState>()((set) => ({
  requests: {},
  context: INITIAL_CONTEXT,
  request: (kind, payload = null) =>
    set((s) => ({
      requests: { ...s.requests, [kind]: { kind, payload: payload ?? null, at: s.requests[kind]?.at ?? Date.now() } },
    })),
  release: (kind) =>
    set((s) => {
      if (!s.requests[kind]) return s;
      const next = { ...s.requests };
      delete next[kind];
      return { requests: next };
    }),
  setContext: (patch) =>
    set((s) => {
      const next = { ...s.context, ...patch };
      return next.pathname === s.context.pathname && next.compact === s.context.compact && next.short === s.context.short
        ? s
        : { context: next };
    }),
}));

/** Non-React access (the 402 router in lib/api/errors.ts, the socket client). */
export const overlays = {
  request: (kind: OverlayKind, payload?: OverlayPayload | null) => useOverlayStore.getState().request(kind, payload),
  release: (kind: OverlayKind) => useOverlayStore.getState().release(kind),
  presentationOf: (kind: OverlayKind): OverlayPresentation => {
    const s = useOverlayStore.getState();
    return resolvePresentations(s.requests, s.context)[kind];
  },
  payloadOf: (kind: OverlayKind): OverlayPayload | null => useOverlayStore.getState().requests[kind]?.payload ?? null,
};

/** How `kind` should render now; re-renders when it changes. */
export function useOverlayPresentation(kind: OverlayKind): OverlayPresentation {
  return useOverlayStore((s) => resolvePresentations(s.requests, s.context)[kind]);
}
