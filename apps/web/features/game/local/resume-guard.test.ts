// fix-r9 item 1: the inline script hides a bot game's screen only when this device's journal is newer than the render.
import assert from "node:assert/strict";
import { test } from "node:test";
import { RESUME_GUARD_ATTR, resumeGuardScript } from "./resume-guard";

function run(script: string, stored: Record<string, string>, nav: string | null = "navigate") {
  const attrs = new Map<string, string>();
  const timers: (() => void)[] = [];
  const doc = { documentElement: { setAttribute: (k: string, v: string) => attrs.set(k, v), removeAttribute: (k: string) => attrs.delete(k) } };
  const perf = nav === null ? undefined : { getEntriesByType: () => [{ type: nav }] };
  new Function("document", "localStorage", "setTimeout", "performance", script)(doc, { getItem: (k: string) => stored[k] ?? null }, (fn: () => void) => timers.push(fn), perf);
  return { attrs, timers };
}

test("hidden for a pending end or a newer rev; shown otherwise; never longer than the cap", () => {
  const s = resumeGuardScript("cgame0000000000000000001", 4);
  const key = "rc:bot:cgame0000000000000000001";
  const ended = run(s, { [key]: JSON.stringify({ rev: 4, pendingComplete: { result: "b" } }) });
  assert.equal(ended.attrs.has(RESUME_GUARD_ATTR), true);
  ended.timers.forEach((t) => t());
  assert.equal(ended.attrs.has(RESUME_GUARD_ATTR), false, "the cap");
  assert.equal(run(s, { [key]: JSON.stringify({ rev: 6 }) }).attrs.has(RESUME_GUARD_ATTR), true, "moves the server has not got");
  assert.equal(run(s, { [key]: JSON.stringify({ rev: 4 }) }).attrs.has(RESUME_GUARD_ATTR), false, "the same line");
  assert.equal(run(s, {}).attrs.has(RESUME_GUARD_ATTR), false, "no journal");
  assert.equal(run(s, { [key]: "{bad" }).attrs.has(RESUME_GUARD_ATTR), false, "an unreadable journal");
  assert.doesNotMatch(resumeGuardScript("</script>", 1), /<\/script>/);
});

// fix-r10 (staging e3085453: a reload with no journal and a render from before the end showed a playable game): on a
// reload or a Back/Forward load the screen stays hidden until the page has checked the server (capped).
test("hidden on a reload or a Back/Forward load whatever the journal; a plain navigation follows the journal", () => {
  const s = resumeGuardScript("cgame0000000000000000001", 4);
  const key = "rc:bot:cgame0000000000000000001";
  const reload = run(s, {}, "reload");
  assert.equal(reload.attrs.has(RESUME_GUARD_ATTR), true, "a reload, no journal");
  reload.timers.forEach((t) => t());
  assert.equal(reload.attrs.has(RESUME_GUARD_ATTR), false, "the cap");
  assert.equal(run(s, { [key]: JSON.stringify({ rev: 4 }) }, "back_forward").attrs.has(RESUME_GUARD_ATTR), true, "Back/Forward");
  assert.equal(run(s, {}, "navigate").attrs.has(RESUME_GUARD_ATTR), false, "a plain navigation without a journal");
  assert.equal(run(s, {}, null).attrs.has(RESUME_GUARD_ATTR), false, "no navigation timing");
  assert.equal(run(s, { [key]: JSON.stringify({ rev: 6 }) }, null).attrs.has(RESUME_GUARD_ATTR), true, "the journal rule without navigation timing");
});
