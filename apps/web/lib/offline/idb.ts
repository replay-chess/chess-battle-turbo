// Offline data snapshots for the /offline page (phase-11 plan S19, D12; client-data-layer §7.5). IndexedDB
// `rc-offline` (the store P5's session snapshots use, lib/offline/snapshots.ts), keys:
//   current               { v, ref }                          the member this device last signed in as (device-level)
//   u:<ref>:shell         { v, savedAt, initials, name }       the offline frame's avatar and label
//   u:<ref>:bank:due      { v, savedAt, due, thumbs[≤4] }      Mistake Bank row "6 due · saved this morning" + iPad boards
//   u:<ref>:review:last   { v, savedAt, gameRef, title, playedAt } Last review row "Two Knights vs tal_fan_77 · Today"
//   u:<ref>:engine:ready  { v, savedAt }                       the engine loaded once on this device (Play vs bot row)
// Written by the product's own screens while online (AppSwBoot, the bank screen, the review screen, EngineProvider);
// read by the static /offline page, which has no server data. Rows whose data is missing are hidden (D12). Sign-out
// deletes `u:<ref>:*` (snapshots.ts clearSessionSnapshots) and `current` (clearCurrentUser, lib/auth/sign-out.ts).
// Every function is best effort: it never throws, and does nothing where IndexedDB is missing.
import { createStore, del, get, set, type UseStore } from "idb-keyval";
import { OFFLINE_DB, OFFLINE_STORE } from "./snapshots";

export const CURRENT_KEY = "current";
export const BANK_THUMBS_MAX = 4;

export type CurrentRecord = { v: 1; ref: string };
export type ShellSnapshot = { v: 1; savedAt: number; initials: string; name: string };
export type BankThumb = { fen: string; orient: "w" | "b"; label: string };
export type BankDueSnapshot = { v: 1; savedAt: number; due: number; thumbs: BankThumb[] };
export type ReviewLastSnapshot = { v: 1; savedAt: number; gameRef: string; title: string; playedAt: string };
export type EngineReadySnapshot = { v: 1; savedAt: number };

export type SnapshotKind = "shell" | "bank:due" | "review:last" | "engine:ready";
type SnapshotOf<K extends SnapshotKind> = K extends "shell"
  ? ShellSnapshot
  : K extends "bank:due"
    ? BankDueSnapshot
    : K extends "review:last"
      ? ReviewLastSnapshot
      : EngineReadySnapshot;

export function userKey(ref: string, kind: SnapshotKind): string {
  return `u:${ref}:${kind}`;
}

/** The key/value store (injectable: tests use fake-indexeddb or a Map). */
export interface OfflineKv {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
}

let store: UseStore | null = null;
const idbKv: OfflineKv = {
  get: <T,>(k: string) => {
    store ??= createStore(OFFLINE_DB, OFFLINE_STORE);
    return get<T>(k, store);
  },
  set: (k, v) => {
    store ??= createStore(OFFLINE_DB, OFFLINE_STORE);
    return set(k, v, store);
  },
  del: (k) => {
    store ??= createStore(OFFLINE_DB, OFFLINE_STORE);
    return del(k, store);
  },
};

let kv: OfflineKv = idbKv;
/** Tests only. */
export function setOfflineKv(next: OfflineKv | null): void {
  kv = next ?? idbKv;
}

function available(): boolean {
  return kv !== idbKv || typeof indexedDB !== "undefined";
}

async function safe<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  if (!available()) return fallback;
  try {
    return await fn();
  } catch {
    return fallback;
  }
}

const REF = /^[A-Za-z0-9_-]{1,64}$/;
const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object";
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isStr = (v: unknown, max = 200): v is string => typeof v === "string" && v.length > 0 && v.length <= max;

/** Shape checks for what comes back from storage (another build may have written it). */
export const validSnapshot: { [K in SnapshotKind]: (v: unknown) => v is SnapshotOf<K> } = {
  shell: (v): v is ShellSnapshot => isObj(v) && v.v === 1 && isNum(v.savedAt) && isStr(v.initials, 3) && isStr(v.name, 120),
  "bank:due": (v): v is BankDueSnapshot =>
    isObj(v) &&
    v.v === 1 &&
    isNum(v.savedAt) &&
    isNum(v.due) &&
    v.due >= 0 &&
    Array.isArray(v.thumbs) &&
    v.thumbs.length <= BANK_THUMBS_MAX &&
    v.thumbs.every((t) => isObj(t) && isStr(t.fen, 100) && (t.orient === "w" || t.orient === "b") && isStr(t.label, 80)),
  "review:last": (v): v is ReviewLastSnapshot =>
    isObj(v) && v.v === 1 && isNum(v.savedAt) && isStr(v.gameRef, 64) && REF.test(v.gameRef) && isStr(v.title, 160) && isStr(v.playedAt, 40),
  "engine:ready": (v): v is EngineReadySnapshot => isObj(v) && v.v === 1 && isNum(v.savedAt),
};

export async function writeSnapshot<K extends SnapshotKind>(ref: string, kind: K, value: SnapshotOf<K>): Promise<void> {
  if (!REF.test(ref) || !validSnapshot[kind](value)) return;
  await safe(() => kv.set(userKey(ref, kind), value), undefined);
}

export async function readSnapshot<K extends SnapshotKind>(ref: string, kind: K): Promise<SnapshotOf<K> | null> {
  if (!REF.test(ref)) return null;
  return safe(async () => {
    const v = await kv.get<unknown>(userKey(ref, kind));
    return validSnapshot[kind](v) ? (v as SnapshotOf<K>) : null;
  }, null);
}

/** The (app) boot: this device's member now. */
export async function writeCurrentUser(ref: string): Promise<void> {
  if (!REF.test(ref)) return;
  await safe(() => kv.set(CURRENT_KEY, { v: 1, ref } satisfies CurrentRecord), undefined);
}

export async function readCurrentUser(): Promise<string | null> {
  return safe(async () => {
    const v = await kv.get<unknown>(CURRENT_KEY);
    return isObj(v) && v.v === 1 && typeof v.ref === "string" && REF.test(v.ref) ? v.ref : null;
  }, null);
}

/** Sign-out: the device has no member any more (the `u:<ref>:*` keys go with snapshots.ts). */
export async function clearCurrentUser(): Promise<void> {
  await safe(() => kv.del(CURRENT_KEY), undefined);
}

export type OfflineSummary = {
  ref: string | null;
  shell: ShellSnapshot | null;
  bank: BankDueSnapshot | null;
  review: ReviewLastSnapshot | null;
  engine: EngineReadySnapshot | null;
};

/** Everything the /offline page shows, for the current member (all null when nobody is signed in here). */
export async function readOfflineSummary(): Promise<OfflineSummary> {
  const ref = await readCurrentUser();
  if (!ref) return { ref: null, shell: null, bank: null, review: null, engine: null };
  const [shell, bank, review, engine] = await Promise.all([
    readSnapshot(ref, "shell"),
    readSnapshot(ref, "bank:due"),
    readSnapshot(ref, "review:last"),
    readSnapshot(ref, "engine:ready"),
  ]);
  return { ref, shell, bank, review, engine };
}

/** "KN" from "knightowl_88" (number-only words skipped), "MC" from "Magnus Carlsen". */
export function initialsOf(name: string): string {
  const words = name
    .replace(/[_\-.]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((w) => /\p{L}/u.test(w));
  if (!words.length) return "?";
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return (words[0]![0]! + words[words.length - 1]![0]!).toUpperCase();
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** "saved this morning" | "saved this afternoon" | "saved this evening" | "saved yesterday" | "saved Nov 12" (local time). */
export function savedLabel(savedAt: number, now: number): string {
  const saved = new Date(savedAt);
  const today = new Date(now);
  if (sameDay(saved, today)) {
    const h = saved.getHours();
    return h < 12 ? "saved this morning" : h < 18 ? "saved this afternoon" : "saved this evening";
  }
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (sameDay(saved, yesterday)) return "saved yesterday";
  return `saved ${saved.toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
}

/** "Today" | "Yesterday" | "Nov 12" (local time). */
export function dayLabel(iso: string, now: number): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const today = new Date(now);
  if (sameDay(d, today)) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (sameDay(d, yesterday)) return "Yesterday";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
