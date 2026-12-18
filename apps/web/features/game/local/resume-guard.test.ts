// fix-r9 item 1: the inline script hides a bot game's screen only when this device's journal is newer than the render.
import assert from "node:assert/strict";
import { test } from "node:test";
import { RESUME_GUARD_ATTR, resumeGuardScript } from "./resume-guard";

function run(script: string, stored: Record<string, string>) {
  const attrs = new Map<string, string>();
  const timers: (() => void)[] = [];
  const doc = { documentElement: { setAttribute: (k: string, v: string) => attrs.set(k, v), removeAttribute: (k: string) => attrs.delete(k) } };
  new Function("document", "localStorage", "setTimeout", script)(doc, { getItem: (k: string) => stored[k] ?? null }, (fn: () => void) => timers.push(fn));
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
