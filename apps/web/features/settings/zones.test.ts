import assert from "node:assert/strict";
import { test } from "node:test";
import { ZONE_ALIASES, canonicalZone, sameZone, zoneList } from "./zones";

test("aliases map to the current IANA name; other zones are unchanged", () => {
  assert.equal(canonicalZone("Asia/Calcutta"), "Asia/Kolkata");
  assert.equal(canonicalZone("Asia/Katmandu"), "Asia/Kathmandu");
  assert.equal(canonicalZone("Europe/Kiev"), "Europe/Kyiv");
  assert.equal(canonicalZone("Europe/London"), "Europe/London");
  assert.equal(canonicalZone("UTC"), "UTC");
});

test("every alias and its target are valid Intl zones with the same offset", () => {
  const at = new Date("2026-12-02T12:00:00Z");
  const offset = (tz: string) =>
    new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "longOffset" }).formatToParts(at).find((p) => p.type === "timeZoneName")?.value;
  for (const [alias, target] of Object.entries(ZONE_ALIASES)) {
    assert.equal(offset(alias), offset(target), `${alias} → ${target}`);
  }
});

test("the list is canonical, without duplicates, and keeps the stored zone", () => {
  const list = zoneList(["Asia/Calcutta", "Asia/Kolkata", "Europe/London"], "Asia/Calcutta");
  assert.deepEqual(list.sort(), ["Asia/Calcutta", "Asia/Kolkata", "Europe/London"]);
  assert.deepEqual(zoneList(["Asia/Calcutta", "Europe/London"], "Europe/London").sort(), ["Asia/Kolkata", "Europe/London"]);
  assert.deepEqual(zoneList([], "Pacific/Chatham"), ["Pacific/Chatham"]);
});

test("an alias and its current name are the same zone", () => {
  assert.equal(sameZone("Asia/Calcutta", "Asia/Kolkata"), true);
  assert.equal(sameZone("Asia/Kolkata", "Asia/Kathmandu"), false);
});
