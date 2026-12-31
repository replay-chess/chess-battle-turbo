// The service worker's own code (phase-11 plan §7.6, D11): @ducanh2912/next-pwa builds this entry
// (`customWorkerSrc: "worker"`, config/pwa/p11.mjs, NEXT_PUBLIC_PWA_V3 builds only) into public/worker-<hash>.js and
// importScripts it at the top of sw.js, before Workbox registers its routes: the listeners below run first.
//
// Each module installs its own listeners when it runs inside a service worker (sw-types.ts `serviceWorkerScope`) and
// keeps a pure core for its unit test. P10 appends `import "./push";` (its push and notificationclick handlers).
import "./user";
import "./navigation";
import "./pages";
import "./hedge";
import "./update";
import "./purge";
import "./sync";
import "./push";
import "./legacy-evict";
