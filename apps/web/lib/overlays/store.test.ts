// Overlay arbitration (phase-11 plan §8.6, §12.1 `lib/overlays/store.test.ts`): consent blocks install/update; the
// renew sheet is deferred to a chip in game; P2's restart chip coexists; the session modal pre-empts everything.
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import {
  OVERLAY_KINDS,
  OVERLAY_PRIORITY,
  isImmersivePath,
  overlays,
  resolvePresentations,
  useOverlayStore,
  type OverlayContext,
  type OverlayKind,
  type OverlayRequest,
} from "./store";

const req = (...kinds: OverlayKind[]): Partial<Record<OverlayKind, OverlayRequest>> =>
  Object.fromEntries(kinds.map((kind, i) => [kind, { kind, payload: null, at: i }]));

const DESKTOP_HOME: OverlayContext = { pathname: "/home", compact: false };
const PHONE_HOME: OverlayContext = { pathname: "/home", compact: true };
const DESKTOP_GAME: OverlayContext = { pathname: "/game/g_123", compact: false };
const PHONE_GAME: OverlayContext = { pathname: "/game/g_123", compact: true };

describe("§8.6 priorities", () => {
  it("orders the six kinds as the table does", () => {
    const sorted = [...OVERLAY_KINDS].sort((a, b) => OVERLAY_PRIORITY[a] - OVERLAY_PRIORITY[b]);
    assert.deepEqual(sorted, ["session_expired", "maintenance_restart", "renew_sheet", "cookie_consent", "pwa_install", "pwa_update"]);
  });
});

describe("immersive routes (matched by path, R0.4)", () => {
  for (const p of ["/game/abc", "/review/abc", "/review/abc/complete", "/train/bank/session", "/train/puzzles", "/learn/lessons/forks", "/practice", "/queue", "/play/online"]) {
    it(`${p} is immersive`, () => assert.equal(isImmersivePath(p), true));
  }
  for (const p of ["/", "/home", "/train", "/train/bank", "/games", "/play", "/review", "/settings", "/pricing", "/gamesx"]) {
    it(`${p} is not immersive`, () => assert.equal(isImmersivePath(p), false));
  }
  it("ignores the query and hash", () => assert.equal(isImmersivePath("/practice?fen=x#y"), true));
});

describe("resolvePresentations (the §8.6 table)", () => {
  it("nothing requested: everything idle", () => {
    const out = resolvePresentations({}, DESKTOP_HOME);
    for (const k of OVERLAY_KINDS) assert.equal(out[k], "idle", k);
  });

  it("each prompt alone shows on a normal page", () => {
    for (const k of ["renew_sheet", "cookie_consent", "pwa_install", "pwa_update", "session_expired"] as const) {
      assert.equal(resolvePresentations(req(k), DESKTOP_HOME)[k], "shown", k);
    }
    assert.equal(resolvePresentations(req("maintenance_restart"), DESKTOP_HOME).maintenance_restart, "chip");
  });

  it("consent blocks the install and update prompts until answered", () => {
    const out = resolvePresentations(req("cookie_consent", "pwa_install", "pwa_update"), DESKTOP_HOME);
    assert.equal(out.cookie_consent, "shown");
    assert.equal(out.pwa_install, "deferred");
    assert.equal(out.pwa_update, "deferred");
    // Answered (released): the update card shows; install still waits while another prompt is shown.
    const after = resolvePresentations(req("pwa_install", "pwa_update"), DESKTOP_HOME);
    assert.equal(after.pwa_update, "shown");
    assert.equal(after.pwa_install, "deferred");
    assert.equal(resolvePresentations(req("pwa_install"), DESKTOP_HOME).pwa_install, "shown");
  });

  it("consent over a board: deferred on phones/iPad portrait, an in-flow bar on desktop", () => {
    assert.equal(resolvePresentations(req("cookie_consent"), PHONE_GAME).cookie_consent, "deferred");
    assert.equal(resolvePresentations(req("cookie_consent"), DESKTOP_GAME).cookie_consent, "shown");
    assert.equal(resolvePresentations(req("cookie_consent"), PHONE_HOME).cookie_consent, "shown");
  });

  it("a short compact screen: the card waits on Home and the Train hub (their first screen holds a board), not elsewhere", () => {
    for (const pathname of ["/home", "/train"]) {
      assert.equal(resolvePresentations(req("cookie_consent"), { pathname, compact: true, short: true }).cookie_consent, "deferred", pathname);
      assert.equal(resolvePresentations(req("cookie_consent"), { pathname, compact: true, short: false }).cookie_consent, "shown", pathname);
      assert.equal(resolvePresentations(req("cookie_consent"), { pathname, compact: false, short: true }).cookie_consent, "shown", pathname);
    }
    for (const pathname of ["/games", "/train/bank", "/settings"]) {
      assert.equal(resolvePresentations(req("cookie_consent"), { pathname, compact: true, short: true }).cookie_consent, "shown", pathname);
    }
  });

  it("the renew sheet is a chip in game and pre-empts 4–7 elsewhere", () => {
    const game = resolvePresentations(req("renew_sheet", "pwa_update"), DESKTOP_GAME);
    assert.equal(game.renew_sheet, "chip");
    assert.equal(game.pwa_update, "chip", "the in-game update chip coexists with the renew chip");
    const page = resolvePresentations(req("renew_sheet", "cookie_consent", "pwa_install", "pwa_update"), DESKTOP_HOME);
    assert.equal(page.renew_sheet, "shown");
    assert.equal(page.cookie_consent, "deferred");
    assert.equal(page.pwa_install, "deferred");
    assert.equal(page.pwa_update, "deferred");
  });

  it("P2's restart chip coexists with every prompt", () => {
    const out = resolvePresentations(req("maintenance_restart", "renew_sheet", "cookie_consent", "pwa_update"), DESKTOP_GAME);
    assert.equal(out.maintenance_restart, "chip");
    assert.equal(out.renew_sheet, "chip");
    assert.equal(out.cookie_consent, "shown");
    const home = resolvePresentations(req("maintenance_restart", "pwa_install"), DESKTOP_HOME);
    assert.equal(home.maintenance_restart, "chip");
    assert.equal(home.pwa_install, "shown", "a chip is not a prompt that blocks install");
  });

  it("install never shows on a board route; update shows as the in-game chip", () => {
    const out = resolvePresentations(req("pwa_install", "pwa_update"), PHONE_GAME);
    assert.equal(out.pwa_install, "deferred");
    assert.equal(out.pwa_update, "chip");
  });

  it("the session modal pre-empts everything (a chip in game)", () => {
    const all = req(...OVERLAY_KINDS);
    const page = resolvePresentations(all, DESKTOP_HOME);
    assert.equal(page.session_expired, "shown");
    for (const k of OVERLAY_KINDS.filter((k) => k !== "session_expired")) assert.equal(page[k], "deferred", k);
    assert.equal(resolvePresentations(all, DESKTOP_GAME).session_expired, "chip");
  });
});

describe("useOverlayStore", () => {
  beforeEach(() => useOverlayStore.setState({ requests: {}, context: { pathname: "/", compact: false } }));

  it("request is idempotent and keeps the first time; release drops it", () => {
    overlays.request("pwa_update", { reason: "waiting" });
    const first = useOverlayStore.getState().requests.pwa_update!.at;
    overlays.request("pwa_update", { reason: "poll" });
    assert.equal(useOverlayStore.getState().requests.pwa_update!.at, first);
    assert.deepEqual(overlays.payloadOf("pwa_update"), { reason: "poll" });
    assert.equal(overlays.presentationOf("pwa_update"), "shown");
    overlays.release("pwa_update");
    assert.equal(overlays.presentationOf("pwa_update"), "idle");
    assert.equal(overlays.payloadOf("pwa_update"), null);
  });

  it("follows the context the host sets", () => {
    overlays.request("pwa_install");
    assert.equal(overlays.presentationOf("pwa_install"), "shown");
    useOverlayStore.getState().setContext({ pathname: "/game/x" });
    assert.equal(overlays.presentationOf("pwa_install"), "deferred");
    const before = useOverlayStore.getState();
    useOverlayStore.getState().setContext({ pathname: "/game/x" });
    assert.equal(useOverlayStore.getState(), before, "an unchanged context does not notify");
  });

  it("releasing a kind that was never requested is a no-op", () => {
    const before = useOverlayStore.getState();
    overlays.release("renew_sheet");
    assert.equal(useOverlayStore.getState(), before);
  });
});
