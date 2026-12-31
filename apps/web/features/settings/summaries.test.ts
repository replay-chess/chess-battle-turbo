import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { prefsSectionDefaults } from "@repo/contracts/http/preferences.plain";
import { withModal } from "./board-sheet-url";
import {
  appearanceSummary,
  boardSummary,
  connectedSummary,
  maskEmail,
  membershipRowSummary,
  notificationsSummary,
  piecesSummary,
  sectionOfPath,
  soundsSummary,
  trainingSummary,
  visibleSections,
} from "./summaries";
import { settingsChangedEvents } from "./telemetry";

describe("settings summaries (phase-10 §4.5)", () => {
  it("the board's examples", () => {
    assert.equal(boardSummary({ theme: "walnut", coords: "inside" }), "Walnut · coordinates inside");
    assert.equal(boardSummary({ theme: "contrast", coords: "off" }), "High contrast · coordinates off");
    assert.equal(piecesSummary({ shadow: "classic" }), "ReplayChess · classic");
    assert.equal(soundsSummary({ volume: 60 }), "Volume 60%");
    assert.equal(soundsSummary({ volume: 0 }), "Muted");
    assert.equal(trainingSummary({ bankDailyCap: 10, newPerDay: 5, releaseHour: 8 }), "10 a day · 5 new · 08:00");
    assert.equal(appearanceSummary({ theme: "system" }), "Match system");
    assert.equal(appearanceSummary({ theme: "dark" }), "Dark");
    assert.equal(maskEmail("rohit@gmail.com"), "r••••@gmail.com");
    assert.equal(maskEmail("nope"), "••••");
  });

  it("notifications: push and email / push only / email only / off", () => {
    const d = prefsSectionDefaults().notifications;
    assert.equal(notificationsSummary(d), "Push and email");
    const off = Object.fromEntries(Object.keys(d.channels).map((k) => [k, { push: false, email: false }]));
    assert.equal(notificationsSummary({ channels: off }), "Off");
    assert.equal(notificationsSummary({ channels: { ...off, weekly_progress: { push: false, email: true } } }), "Email only");
    assert.equal(notificationsSummary({ channels: { ...off, challenge: { push: true, email: false } } }), "Push only");
  });

  it("connected and membership rows", () => {
    assert.equal(connectedSummary([]), "Nothing linked");
    assert.equal(connectedSummary([{ provider: "chesscom" }]), "Chess.com linked");
    assert.equal(connectedSummary([{ provider: "chesscom" }, { provider: "lichess" }]), "Both linked");
    assert.equal(membershipRowSummary({ state: "member", interval: "month", planKey: "monthly" }), "Coaching · monthly");
    assert.equal(membershipRowSummary({ state: "cancelling", interval: "year", planKey: "yearly" }), "Coaching · yearly");
    assert.equal(membershipRowSummary({ state: "trial", interval: null, planKey: null }), "Coaching · trial");
    assert.equal(membershipRowSummary({ state: "paused", interval: "month", planKey: "monthly" }), "Coaching · paused");
    assert.equal(membershipRowSummary({ state: "lapsed", interval: null, planKey: null }), "No membership");
    // fix-r23 B: the paywall off, no plan held.
    assert.equal(membershipRowSummary({ state: "none", interval: null, planKey: null, paywall: false }), "Free for now");
    assert.equal(membershipRowSummary({ state: "none", interval: null, planKey: null, paywall: true }), "No membership");
  });

  it("D14: non-members see the Account group only; Training needs P5's flag", () => {
    assert.deepEqual(visibleSections({ member: false, training: true }).map((s) => s.key), ["account", "connected", "membership"]);
    const all = visibleSections({ member: true, training: true }).map((s) => s.key);
    assert.deepEqual(all, ["board", "pieces", "sounds", "training", "appearance", "notifications", "account", "connected", "membership"]);
    assert.equal(visibleSections({ member: true, training: false }).some((s) => s.key === "training"), false);
    assert.equal(sectionOfPath("/settings"), null);
    assert.equal(sectionOfPath("/settings/board"), "board");
    assert.equal(sectionOfPath("/settings/nope"), null);
  });

  it("settings_changed: one event per section, keys without the section and never values", () => {
    assert.deepEqual(settingsChangedEvents(["board.theme", "board.coords", "notifications.channels.challenge.push", "play.tc", "sound.volume"]), [
      { section: "board", keys: ["theme", "coords"] },
      { section: "notifications", keys: ["channels.challenge.push"] },
      { section: "sounds", keys: ["volume"] },
    ]);
  });

  it("the board-settings modal URL keeps the path, other params and the hash", () => {
    assert.equal(withModal("http://h/game/abc?x=1#m", "board-settings"), "/game/abc?x=1&modal=board-settings#m");
    assert.equal(withModal("http://h/game/abc?modal=board-settings&x=1", null), "/game/abc?x=1");
  });
});
