// Phase 9 route classes (phase-09 plan §7.6, §11.1; interface check §0.1–§0.3; route-map.md §5). Pure data; the
// classifier is ./index.ts.
//
// Public: the challenge accept page `/join/<code>` (P1 listed `/join(.*)` as a member page; the accept page has a
// signed-out state, V3ChallengeAcceptGuest, and an OG preview) and the shared position `/s/<code>`. Both read the
// session when there is one (the `(app)` layout picks the chrome; the page decides its state), so they are `public`,
// not `public_static`: Clerk runs and a signed-in viewer is recognised. The legacy `/join/<cuid>` link keeps its
// sign-in requirement inside the page (interface check §0.3), because middleware no longer sends it to sign-in.
// `/join` itself and `/join-tournament/*` keep P1's classes (`/join/(.*)` matches below `/join/` only).
//
// Member, unchanged: `/play(.*)` (the hub, `/play/online`, `/play/friend/<code>`) stays P1's member pattern.
//
// API: none in `noClerkApi`. The plan lists CHL-2 `GET /api/challenges/{code}` and SP-2 `GET /api/shared-positions/
// {code}` there, but route classes match paths, not methods, and the same paths serve CHL-3/4/5 and SP-3, whose
// handlers need Clerk's `auth()` (it throws when the middleware skipped Clerk). The two public GETs keep the default
// `api` class: their handlers never read the session, and route() strips (in strict mode: refuses) a Set-Cookie on a
// `public-static` response, so the CDN copy stays shareable (WP-A1 hand-back, plan clarification).

export const publicPages: readonly string[] = ["/join/(.*)", "/s/(.*)"];

export const memberPages: readonly string[] = [];

export const signedInPages: readonly string[] = [];

export const noClerkApi: readonly string[] = [];
