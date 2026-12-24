// Every body against the server's own schemas, through the endpoint registry.
import assert from "node:assert/strict";
import { test } from "node:test";
import { OpeningsMeta, PositionsMeta } from "@repo/contracts/http/catalog";
import { CoachStreamEvent } from "@repo/contracts/http/coach";
import { ERROR_STATUS, SUBSCRIPTION_REASONS, type ErrorCode } from "@repo/contracts/http/codes";
import { successStatusOf } from "@repo/contracts/http/endpoint";
import { ErrorEnvelope, OkMeta } from "@repo/contracts/http/envelope";
import { GamesPageMeta } from "@repo/contracts/http/games";
import { PlayerGamesMeta } from "@repo/contracts/http/players";
import { BankPageMeta } from "@repo/contracts/http/train";
import type { z } from "zod";
import { CLIENT, WEB_ONLY } from "../src/scenarios/client";
import { KEPT } from "../src/scenarios/failures";
import { unknownKeys } from "../src/writer";
import { ENDPOINTS, endpointOf, find, NAMES, none, readJson, ROUTE_FILES, walkFiles, ROOT, type Answer, type Obj } from "./support/read";

const META: Record<string, z.ZodType> = { "me.games": GamesPageMeta, "players.games": PlayerGamesMeta, "catalog.positions.list": PositionsMeta, "catalog.openings.list": OpeningsMeta, "train.bank": BankPageMeta };
const issues = (e: z.ZodError) => e.issues.slice(0, 3).map((i) => `${i.path.join(".")} ${i.message}`).join("; ");
const typeOf = (a: Answer) => a.headers?.["content-type"] ?? "application/json";

test("every route is an endpoint of the registry", () => {
  // The one route that is not ours: the storage that takes the new avatar (the `uploadUrl` of me.avatar.uploadUrl).
  const outside = (r: { route: { method: string; path: string } }) => r.route.method === "PUT" && r.route.path === "/avatar";
  none(ROUTE_FILES.filter((r) => !outside(r) && !endpointOf(r.route.method, r.route.path)).map((r) => `${r.scenario}: ${r.route.method} ${r.route.path}`), "unknown endpoints");
});

test("every success body parses, with nothing the contract does not know", () => {
  const problems: string[] = [];
  let checked = 0;
  for (const { route, file, answer } of ROUTE_FILES) {
    if (route.kind === "sse" || answer.status >= 400) continue;
    const def = endpointOf(route.method, route.path);
    if (!def) continue;
    const say = (text: string) => problems.push(`${file} (${def.id}): ${text}`);
    if (answer.status === 204) {
      if (answer.body !== null) say("204 with a body");
      continue;
    }
    if (typeOf(answer) !== "application/json") {
      if (typeof answer.body !== "string" && answer.body !== null) say("text answer without text");
      continue;
    }
    if (!def.response) {
      say("has a JSON body, the contract has none");
      continue;
    }
    if (def.responseFormat !== "legacy" && answer.status !== successStatusOf(def) && ![200, 201, 202].includes(answer.status)) say(`status ${answer.status}, expected ${successStatusOf(def)}`);
    const envelope = (def.responseFormat ?? "envelope") === "envelope";
    const data = envelope ? (answer.body as Obj).data : answer.body;
    const parsed = def.response.safeParse(data);
    if (!parsed.success) say(issues(parsed.error));
    // Entities with a union or an open record hide their keys from this check, never the other way round.
    else {
      const extra = unknownKeys(data, parsed.data);
      if (extra.length) say(`unknown ${extra.slice(0, 3).join(", ")}`);
    }
    if (envelope) {
      const { meta } = answer.body as Obj;
      const rest = Object.keys(answer.body as Obj).filter((k) => k !== "data" && k !== "meta");
      if (rest.length) say(`beside data and meta: ${rest.join(", ")}`);
      const needs = META[def.id];
      if (meta !== undefined || needs) {
        const m = (needs ?? OkMeta).safeParse(meta ?? {});
        if (!m.success && !(needs === GamesPageMeta && route.query?.cursor)) say(`meta: ${issues(m.error)}`);
      }
    }
    checked++;
  }
  none(problems, "bodies do not match @repo/contracts");
  assert.ok(checked > 1_000, `only ${checked} bodies checked`);
});

test("every error body is the server's envelope with the status of its code", () => {
  const problems: string[] = [];
  for (const { file, answer } of ROUTE_FILES) {
    if (answer.status < 400 || typeOf(answer).startsWith("text/html")) continue;
    const parsed = ErrorEnvelope.safeParse(answer.body);
    if (!parsed.success) {
      problems.push(`${file}: ${issues(parsed.error)}`);
      continue;
    }
    const { code, retryAfterSec, details } = parsed.data.error;
    if (ERROR_STATUS[code as ErrorCode] !== answer.status) problems.push(`${file}: ${code} with status ${answer.status}`);
    if (answer.status === 429 && (retryAfterSec === undefined || answer.headers?.["retry-after"] !== String(retryAfterSec))) problems.push(`${file}: 429 without retryAfterSec and its header`);
    if (code === "subscription_required" && !(SUBSCRIPTION_REASONS as readonly unknown[]).includes(details?.reason)) problems.push(`${file}: 402 with reason ${String(details?.reason)}`);
  }
  none(problems, "bad error bodies");
});

test("the failures cover every status and every reason of a 402", () => {
  const seen = new Set<number>();
  const reasons = new Set<unknown>();
  let html = false;
  for (const { answer } of ROUTE_FILES) {
    seen.add(answer.status);
    if (answer.status === 404 && typeOf(answer).startsWith("text/html")) html = true;
    const error = answer.status === 402 ? (answer.body as { error: { code: string; details: Obj } }).error : null;
    if (error?.code === "subscription_required") reasons.add(error.details.reason);
  }
  assert.deepEqual([401, 402, 403, 404, 409, 410, 422, 426, 429, 500, 502, 503].filter((s) => !seen.has(s)), []);
  assert.deepEqual([...reasons].sort(), [...SUBSCRIPTION_REASONS].sort());
  assert.ok(html, "no HTML 404");
});

test("member-default answers everything the apps call", () => {
  const routes = ROUTE_FILES.filter((r) => r.scenario === "member-default");
  const answered = new Set(routes.map((r) => endpointOf(r.route.method, r.route.path)?.id));
  none(CLIENT.filter((e) => !WEB_ONLY.has(e.id) && !answered.has(e.id)).map((e) => `${e.id}: ${e.method} ${e.path}`), "endpoints without an answer");
  none([...WEB_ONLY].filter((id) => !ENDPOINTS.some((e) => e.id === id)), "names in WEB_ONLY that no longer exist");
});

test("errors fails for every endpoint, whatever its parameters", () => {
  const missing = CLIENT.filter((e) => !KEPT.has(e.id)).filter((e) => {
    const found = find("errors", { method: e.method, path: e.path.replace(/\{\w+\}/g, "anything") });
    return !found || readJson<Answer>(found.file).status < 400;
  });
  none(missing.map((e) => e.id), "endpoints that still work in errors");
});

test("the coach streams are frames the client knows, in a sensible order", () => {
  const files = NAMES.flatMap((n) => walkFiles(ROOT, `${n}/`)).filter((f) => f.includes("/sse/"));
  assert.ok(files.length >= 9);
  const problems: string[] = [];
  for (const file of files) {
    const stream = readJson<Answer>(file);
    const events = stream.events ?? [];
    for (const e of events) {
      const parsed = CoachStreamEvent.safeParse({ event: e.event, data: e.data });
      if (!parsed.success) problems.push(`${file} event ${e.id}: ${issues(parsed.error)}`);
      else if (unknownKeys({ event: e.event, data: e.data }, parsed.data).length) problems.push(`${file} event ${e.id}: unknown ${unknownKeys({ event: e.event, data: e.data }, parsed.data).join(", ")}`);
      if (e.afterMs < 0 || e.afterMs > 5_000) problems.push(`${file} event ${e.id}: afterMs ${e.afterMs}`);
    }
    if (!events.every((e, i) => e.id === String(i))) problems.push(`${file}: ids are not 0, 1, 2, …`);
    if (events[0]?.event !== "meta") problems.push(`${file}: does not start with meta`);
    const last = events.at(-1)?.event;
    if (stream.end === "cut" ? last === "done" || last === "error" : last !== "done" && last !== "error") problems.push(`${file}: ends with ${last} and ${stream.end}`);
  }
  none(problems, "problems in streams");
  const has = (name: string, event: string) => (readJson<Answer>(`member-default/sse/${name}.json`).events ?? []).some((e) => e.event === event);
  for (const event of ["sentence", "annotation", "quota", "done"]) assert.ok(has("coach-answer", event), event);
  assert.ok(has("coach-retraction", "retract") || has("coach-retraction", "replace"), "no retraction");
  assert.ok(has("coach-error", "error"));
  assert.equal(readJson<Answer>("member-default/sse/coach-cut.json").end, "cut");
});
