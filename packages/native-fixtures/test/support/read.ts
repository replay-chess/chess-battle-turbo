// Reads scenarios/ as the apps do. `answer` is the matching algorithm of README section 3, written once more from the
// text, not taken from src/.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { HTTP_ENDPOINTS } from "@repo/contracts/http/registry";
import type { EndpointDef } from "@repo/contracts/http/endpoint";
import type { Route, Session, SocketEntry } from "../../src/writer";

export type Json = null | string | number | boolean | Json[] | { [key: string]: Json };
export type Obj = { [key: string]: Json };
export type Answer = { status: number; headers?: Record<string, string>; body: Json; events?: { id: string; afterMs: number; event: string; data: Json }[]; end?: string };
export type Index = { v: number; scenario: string; extends: string | null; title: string; now: string; timeZone: string; session: Session; routes: Route[]; sockets: SocketEntry[] };

export const ROOT = fileURLToPath(new URL("../../scenarios/", import.meta.url));
export const readJson = <T>(file: string): T => JSON.parse(readFileSync(join(ROOT, file), "utf8")) as T;

export const LIST = readJson<{ v: number; aliases: Record<string, string>; scenarios: { name: string; extends: string | null; title: string }[] }>("index.json");
export const NAMES = LIST.scenarios.map((s) => s.name);
const indexes = new Map(NAMES.map((name) => [name, readJson<Index>(`${name}/index.json`)]));
export const indexOf = (name: string): Index => {
  const index = indexes.get(name);
  if (!index) throw new Error(`no scenario ${name}`);
  return index;
};
export function chain(name: string): Index[] {
  const out: Index[] = [];
  for (let at: string | null = name; at; at = indexOf(at).extends) out.push(indexOf(at));
  return out;
}

export const walkFiles = (dir: string, prefix = ""): string[] => readdirSync(join(dir, prefix)).flatMap((n) => (statSync(join(dir, prefix, n)).isDirectory() ? walkFiles(dir, `${prefix}${n}/`) : [`${prefix}${n}`]));

const segmentsMatch = (pattern: string, path: string): boolean => {
  const [a, b] = [pattern.split("/"), path.split("/").map(decodeURIComponent)];
  return a.length === b.length && a.every((s, i) => (/^\{\w+\}$/.test(s) ? b[i] !== "" : s === b[i]));
};

export type Request = { method: string; path: string; query?: Record<string, string>; body?: Json };
export type Found = { scenario: string; route: Route; file: string };
export function find(scenario: string, request: Request): Found | null {
  const fields = typeof request.body === "object" && request.body !== null && !Array.isArray(request.body) ? request.body : {};
  for (const index of chain(scenario)) {
    for (const route of index.routes) {
      if (route.method !== request.method.toUpperCase() || !segmentsMatch(route.path, request.path.replace(/(.)\/$/, "$1"))) continue;
      if (!Object.entries(route.query ?? {}).every(([k, v]) => (v === "*" ? Boolean(request.query?.[k]) : request.query?.[k] === v))) continue;
      if (!Object.entries(route.body ?? {}).every(([k, v]) => fields[k] === v)) continue;
      return { scenario: index.scenario, route, file: `${index.scenario}/${route.file}` };
    }
  }
  return null;
}
export function get(scenario: string, path: string, query?: Record<string, string>): Obj {
  const found = find(scenario, { method: "GET", path, ...(query ? { query } : {}) });
  if (!found) throw new Error(`${scenario}: no answer for ${path}`);
  return (readJson<Answer>(found.file).body as { data: Obj }).data;
}

export const ENDPOINTS = HTTP_ENDPOINTS as readonly EndpointDef[];
/** The registry endpoint of a route: the pattern with the most real segments. */
export function endpointOf(method: string, path: string): EndpointDef | null {
  const literal = (p: string) => p.split("/").filter((s) => !s.startsWith("{")).length;
  const fits = (def: EndpointDef) => {
    const [a, b] = [def.path.split("/"), path.split("/")];
    return def.method === method && a.length === b.length && a.every((s, i) => s.startsWith("{") || s === b[i]);
  };
  return ENDPOINTS.filter(fits).sort((x, y) => literal(y.path) - literal(x.path))[0] ?? null;
}

export type RouteFile = { scenario: string; route: Route; file: string; answer: Answer };
/** Every answer file of every scenario, once for each route that uses it. */
export const ROUTE_FILES: RouteFile[] = NAMES.flatMap((scenario) =>
  indexOf(scenario).routes.flatMap((route) => [route.file, ...(route.then ?? [])].map((file) => ({ scenario, route, file: `${scenario}/${file}`, answer: readJson<Answer>(`${scenario}/${file}`) }))),
);

/** Calls `visit` for each value inside `value`, with its path. */
export function walk(value: Json, visit: (v: Json, path: string) => void, path = ""): void {
  visit(value, path);
  if (Array.isArray(value)) value.forEach((v, i) => walk(v, visit, `${path}[${i}]`));
  else if (typeof value === "object" && value !== null) for (const [k, v] of Object.entries(value)) walk(v, visit, `${path}.${k}`);
}

/** Fails with the first few problems and their number, not with a page of diffs. */
export function none(problems: readonly string[], what: string): void {
  if (problems.length) throw new Error(`${problems.length} ${what}:\n  ${[...new Set(problems)].slice(0, 12).join("\n  ")}`);
}
