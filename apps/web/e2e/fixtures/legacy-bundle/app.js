/*
 * SYNTHETIC FIXTURE (phase-13 interface check R5): the pre-launch client's behaviour that the launch must survive,
 * reconstructed (not captured). Plain browser script, no build step; socket.io-client 4.8 is served next to it.
 *   1. the old service worker and its localStorage keys (the same keys and worker as ../legacy-sw, shared);
 *   2. POST /api/user/sync on load (the old Zustand user store did this on every page);
 *   3. a protocol-v1 socket.io connection: `auth` without `proto`, the legacy token shape; on `connect_error` the old
 *      game page showed its reconnect UI.
 */
/* global io, document, localStorage, window */
(function () {
  "use strict";
  var socketState = document.querySelector('[data-testid="legacy-socket"]');
  var reconnect = document.querySelector('[data-testid="legacy-reconnect"]');
  var sync = document.querySelector('[data-testid="legacy-sync"]');

  localStorage.setItem("chess-user-store", JSON.stringify({ state: { user: null, subscription: null }, version: 0 }));
  localStorage.setItem("chess-data-store", JSON.stringify({ state: { legends: [], openings: [] }, version: 0 }));
  localStorage.setItem("games_completed", "7");
  localStorage.setItem("twitter_share_prompted", "true");
  localStorage.setItem("twitter_share_snoozed_at", "5");
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js", { scope: "/" });

  fetch("/api/user/sync", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ source: "legacy" }) })
    .then(function (res) {
      sync.setAttribute("data-status", String(res.status));
      sync.setAttribute("data-reload", res.headers.get("x-rc-reload") || "");
      return res.json().catch(function () {
        return null;
      });
    })
    .then(function (body) {
      var code = body && body.error && body.error.code;
      sync.setAttribute("data-code", code || "");
      sync.textContent = code ? "Something went wrong (" + code + ")." : "Account synced.";
    })
    .catch(function () {
      sync.setAttribute("data-status", "network-error");
      sync.textContent = "Something went wrong.";
    });

  function connect() {
    socketState.setAttribute("data-state", "connecting");
    var socket = io(window.location.origin, {
      path: "/socket.io/",
      transports: ["websocket"],
      reconnection: false,
      // v1: no `proto`; the legacy `{sub, exp}` token (any value: the server decides the protocol before the token).
      auth: { token: "legacy.v1.synthetic" },
    });
    socket.on("connect", function () {
      socketState.setAttribute("data-state", "connected");
      socketState.textContent = "Connected.";
      reconnect.hidden = true;
    });
    socket.on("connect_error", function (err) {
      socketState.setAttribute("data-state", "error");
      socketState.setAttribute("data-error", (err && err.message) || "");
      socketState.textContent = "Could not reach the game server.";
      reconnect.hidden = false;
      socket.close();
    });
  }
  document.querySelector('[data-testid="legacy-reconnect-button"]').addEventListener("click", connect);
  connect();
})();
