/*
 * SYNTHETIC FIXTURE: a reconstruction, NOT a capture, of the pre-launch site's service worker (phase-13 interface check
 * R5; plan facts table: "The live site's sw.js has skipWaiting + clientsClaim and 18 Workbox caches"). The real file is
 * captured from https://www.playchess.tech/sw.js at T-10 d (owner action) and replaces this one.
 *
 * Shape of a next-pwa / Workbox worker with its default runtime caching: skipWaiting, clientsClaim, a precache list in
 * Workbox's precache cache (`workbox-precache-v2-<scope>`, keys `<url>?__WB_REVISION__=<rev>`), the 18 runtime caches,
 * and a NetworkFirst route for documents into "pages". The server in ./server.ts replaces __LEGACY_PRECACHE_MANIFEST__
 * with precache-manifest.json. No Workbox import: nothing is fetched from the internet.
 */
/* global __LEGACY_PRECACHE_MANIFEST__ */
var PRECACHE_MANIFEST = __LEGACY_PRECACHE_MANIFEST__;
var RUNTIME_CACHES = [
  "apis",
  "pages",
  "pages-rsc",
  "pages-rsc-prefetch",
  "start-url",
  "next-data",
  "next-image",
  "next-static-js-assets",
  "static-js-assets",
  "static-style-assets",
  "static-font-assets",
  "static-image-assets",
  "static-audio-assets",
  "static-video-assets",
  "static-data-assets",
  "cross-origin",
  "google-fonts-stylesheets",
  "google-fonts-webfonts",
];

function fill() {
  var origin = self.location.origin;
  return caches
    .open("workbox-precache-v2-" + self.registration.scope)
    .then(function (pre) {
      return Promise.all(
        PRECACHE_MANIFEST.map(function (entry) {
          var key = new URL(entry.url + "?__WB_REVISION__=" + entry.revision, origin).href;
          return pre.put(key, new Response("/* legacy " + entry.url + " */", { headers: { "content-type": "application/javascript" } }));
        }),
      );
    })
    .then(function () {
      return Promise.all(
        RUNTIME_CACHES.map(function (name) {
          return caches.open(name).then(function (cache) {
            return cache.put(new URL("/__legacy/" + name, origin).href, new Response("legacy " + name));
          });
        }),
      );
    });
}

self.addEventListener("install", function (event) {
  self.skipWaiting();
  event.waitUntil(fill());
});

self.addEventListener("activate", function (event) {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", function (event) {
  var request = event.request;
  if (request.method !== "GET" || request.mode !== "navigate") return;
  if (new URL(request.url).origin !== self.location.origin) return;
  event.respondWith(
    fetch(request)
      .then(function (response) {
        var copy = response.clone();
        if (response.ok) {
          caches.open("pages").then(function (cache) {
            return cache.put(request, copy);
          });
        }
        return response;
      })
      .catch(function () {
        return caches.match(request).then(function (hit) {
          return hit || Response.error();
        });
      }),
  );
});
