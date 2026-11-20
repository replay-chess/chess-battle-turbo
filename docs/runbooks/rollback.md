# Rollback runbook

Phase 11 plan §14.3. Each section says what to do, how long it takes to reach users, and how to check it worked.
WP-C adds §"Auth"; the maintenance switch has its own runbook (`maintenance.md`, WP-F).

## Service worker

The v3 worker (`NEXT_PUBLIC_PWA_V3=on`) caches the offline shell, the member's own pages (`rc-pages:u:<ref>`), public
marketing pages (`rc-public`) and static files. If a worker build misbehaves (pages stuck on an old build, a cache
serving something it should not, installs failing), take it off every device with the **kill-switch build**:

1. **Deploy the kill build.** Set `SW_KILL_SWITCH=1` in the Vercel project's environment for the affected environment
   and redeploy the current commit (no code change). That build compiles `worker-kill/index.ts` instead of
   `worker/index.ts` and registers no route and no precache (`config/pwa/p11.mjs`).
2. **What browsers do.** `/sw.js` and the worker's imported scripts (`worker-*.js`, `fallback-*.js`, `workbox-*.js`)
   are served with `Cache-Control: public, max-age=0, must-revalidate`, so each browser fetches the new `/sw.js` on its
   next navigation. The kill worker installs, takes over at once (`skipWaiting`), deletes **every** Cache Storage cache,
   unregisters itself and reloads the tabs the old worker controlled (once). A page that registers it afresh is not
   controlled by it and is never reloaded by it, so there is no reload loop; it simply installs and removes itself.
   Time to effect: the next navigation of each client.
3. **Check it worked** (any browser that had the app open): DevTools → Application → Service workers shows none for
   the origin, and Cache Storage is empty. Automated: `e2e/specs/system/sw-kill.spec.ts` (`--project=sw-on`; with
   `SW_KILL_ARTIFACTS=<dir>` holding the kill build's `sw.js` and `worker-*.js` it serves the real build output).
4. **Fix forward.** Fix the worker, remove `SW_KILL_SWITCH` (or set it to anything but `1`) and deploy. The pages
   register `/sw.js` again on their next load and install the fixed worker; the precache downloads once (≈ 0.3 MB).
5. **Turning the v3 worker off entirely** is a different lever: `NEXT_PUBLIC_PWA_V3=off` and redeploy builds today's
   worker (static assets only, no offline page). Today's worker skips waiting by itself, so it replaces the v3 worker
   on each browser's next navigation, but it does not delete the v3 caches (`rc-pages:u:*`, `rc-public`, the
   precache): they sit unused until the member signs out (sign-out deletes the runtime caches) or the browser evicts
   them. When they must go at once, deploy the kill build first (steps 1–3), then the switch-off build.

Notes:

- The kill build must stay deployed long enough for returning users to visit once (a week covers most members).
  Keeping it longer only costs one tiny install per page load.
- IndexedDB `rc-offline` (offline snapshots) and `rc-outbox` (unsent training attempts) are not Cache Storage: the
  kill worker leaves them, so no graded attempt is lost. Sign-out still clears them per member.
- Never put `SW_KILL_SWITCH` on a build that should keep offline support: it removes the offline page and every cache.
