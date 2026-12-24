// The small answers: help, notices, search, preferences, consent, push, export, account deletion, player search, PGN.
import { readFileSync } from "node:fs";
import type { AccountPreviewData, LookupData } from "@repo/contracts/http/accounts";
import type { HelpData, HelpPlatform } from "@repo/contracts/http/help";
import type { LegalContent, LegalContentId } from "@repo/contracts/http/legal";
import { PreferencesV1, type NotificationPrefs, type PrefsData } from "@repo/contracts/http/preferences";
import { account } from "./account";
import { LEGEND_CARDS, OPENING_DETAILS, POSITIONS, positionName } from "./catalog";
import { LIBRARY, type LibGame } from "./library";
import { ME, PEOPLE, type Person } from "./people";
import { initials, pgnResult, rowOf } from "./review";
import { days, hours, isoAt, must, refOf, utc } from "./util";

type Content = { help: Record<HelpPlatform, HelpData>; legal: Record<"ios" | "android", Record<LegalContentId, LegalContent>> };
/** Copied from the website by scripts/copy-content.ts. */
const CONTENT = JSON.parse(readFileSync(new URL("../data/content.json", import.meta.url), "utf8")) as Content;
export const help = (platform: HelpPlatform): HelpData => CONTENT.help[platform];
export const legal = (id: LegalContentId, platform: "ios" | "android"): LegalContent => CONTENT.legal[platform][id];

// ── Notices and versions ───────────────────────────────────────────────────────────────────────────────────────
export const STORE = { ios: "https://apps.example.com/replaychess", android: "https://play.example.com/replaychess" };
export const clients = (ios = "1.0.0", android = "1.0.0", latest = "1.0.0") => ({ ios: { min: ios, latest, storeUrl: STORE.ios }, android: { min: android, latest, storeUrl: STORE.android } });
export const notice = (mode: "scheduled" | "active" | "resolved") => ({
  v: 1 as const,
  id: "2026-12-24-database",
  mode,
  startsAt: mode === "scheduled" ? isoAt(hours(3)) : isoAt(-hours(0.25)),
  endsAt: mode === "scheduled" ? isoAt(hours(3.5)) : isoAt(hours(0.5)),
  message: mode === "scheduled" ? "Short update tonight, 21:30 to 22:00 London time. Online games pause for a few minutes." : "We are updating the database. Your games and reviews are safe. We expect to be back at 19:00 London time.",
  affects: mode === "scheduled" ? (["online"] as const) : (["all"] as const),
  statusUrl: "https://status.example.com",
});

// ── Preferences ────────────────────────────────────────────────────────────────────────────────────────────────
export const PREFS: PrefsData = {
  version: 7,
  updatedAt: utc("2026-12-21T20:14"),
  prefs: {
    v: 1,
    board: { theme: "graphite", coords: "inside", lastMove: true, legalMoves: true, orientation: "auto", input: "both", premove: "one", autoQueen: true, tapConfirm: false },
    pieces: { set: "replaychess", shadow: "classic", size: "standard", animation: "normal", materialDiff: true },
    sound: { volume: 70, board: true, lowTimeTick: true, coachVoice: false, voiceRate: "1", haptics: true },
    appearance: { theme: "system", dimBoardInDark: true, motion: "system", language: "en", singleKeyShortcuts: true },
    notifications: {
      channels: {
        challenge: { push: true, email: false },
        tournament_start: { push: true, email: false },
        tournament_new: { push: false, email: false },
        review_ready: { push: true, email: false },
        mistakes_due: { push: true, email: false },
        weekly_progress: { push: true, email: true },
        product_news: { push: false, email: false },
      },
      reminderTime: "19:00",
      quietHours: { enabled: true, start: "22:00", end: "08:00" },
    } as NotificationPrefs,
    ai: { permission: "allowed", version: 1, at: utc("2026-11-28T10:21") },
    play: { lastTab: "legend", tc: "5+3", botStrength: 1200, friendStart: "start", friendRated: true, onlinePosition: "legend", colorBot: "white", colorOnline: "random" },
  },
};
export const FRESH_PREFS: PrefsData = { version: 0, updatedAt: null, prefs: PreferencesV1.parse({}) };

export const TRAIN_PREFS = { timeZone: "Europe/London", dayStartHour: 4, releaseHour: 8, bankDailyCap: 10, newPerDay: 5, autoGrade: true };
export const CONSENT = { consent: { v: 1 as const, analytics: true, replay: false, marketing: false, at: utc("2026-11-28T09:58"), source: "app" as const } };

// ── Search ─────────────────────────────────────────────────────────────────────────────────────────────────────
type Hit = { type: "page" | "help" | "legend" | "position" | "opening" | "game"; ref: string; title: string; subtitle: string; href: string; fen?: string };
const legendHit = (slug: string): Hit => {
  const l = must(LEGEND_CARDS.find((x) => x.slug === slug));
  return { type: "legend", ref: l.slug, title: l.name, subtitle: `${l.years} · ${l.style}`, href: `/legends/${l.slug}` };
};
const positionHit = (slug: string): Hit => {
  const p = must(POSITIONS.find((x) => x.slug === slug));
  return { type: "position", ref: p.slug, title: positionName(slug), subtitle: `${p.event} ${p.year}`, href: `/play/legends/${p.slug}`, fen: p.fen };
};
const openingHit = (slug: string): Hit => {
  const o = must(OPENING_DETAILS.find((x) => x.slug === slug));
  return { type: "opening", ref: o.slug, title: o.name, subtitle: `${o.eco} · ${o.line}`, href: `/openings/${o.slug}`, fen: o.fen };
};
const gameHit = (g: LibGame): Hit => {
  const r = rowOf(g);
  return { type: "game", ref: g.ref, title: `vs ${g.opponent.name}`, subtitle: `${pgnResult(g).replace("-", "–")} · ${r.tc.label} · ${r.playedAtLabel}`.slice(0, 160), href: `/review/${g.ref}`, fen: r.finalFen };
};
const page = (ref: string, title: string, subtitle: string, href: string): Hit => ({ type: "page", ref, title, subtitle, href });
export const SEARCH_PUBLIC: Record<string, Hit[]> = {
  opera: [legendHit("paul-morphy"), positionHit("opera-game"), openingHit("philidor-defense")],
  morphy: [legendHit("paul-morphy"), positionHit("opera-game")],
  fischer: [legendHit("bobby-fischer"), positionHit("byrne-fischer-1956"), openingHit("grunfeld-defense")],
  sicilian: [openingHit("sicilian-defense")],
  cancel: [{ type: "help", ref: "cancel", title: "How do I cancel?", subtitle: "Membership and billing", href: "/help#cancel" }, page("settings-membership", "Membership", "Settings", "/settings/membership")],
};
export const searchMe = (q: string): Hit[] => {
  const games = LIBRARY.filter((g) => g.opponent.name.toLowerCase().includes(q) || (g.legend?.title ?? "").toLowerCase().includes(q)).slice(0, 5).map(gameHit);
  return [...(SEARCH_PUBLIC[q] ?? []), ...games];
};
export const DEFAULT_HITS: Hit[] = [legendHit("mikhail-tal"), positionHit("kasparov-topalov-1999"), openingHit("italian-game"), page("train", "Train", "Your position bank and puzzles", "/train")];

// ── Players ────────────────────────────────────────────────────────────────────────────────────────────────────
export const playerHit = (p: Person) => ({ username: p.username, displayName: p.name, initials: initials(p.username), avatarUrl: p.avatar, headline: { label: "Rapid", rating: p.rapid } });
export const ALL_PLAYERS = Object.values(PEOPLE).map(playerHit);
export const playersMatching = (q: string) => ({ items: ALL_PLAYERS.filter((p) => p.username.includes(q)).slice(0, 8) });

// ── Push, export, deletion, blocks ─────────────────────────────────────────────────────────────────────────────
export const PUSH_LIST = {
  items: [
    { id: refOf("push:phone"), platform: "ios_app" as const, createdAt: utc("2026-11-28T10:12"), lastSuccessAt: utc("2026-12-24T16:15"), disabled: false, endpointHash: "7d1f0c3be5a92468" },
    { id: refOf("push:tablet"), platform: "android_app" as const, createdAt: utc("2026-12-02T08:20"), lastSuccessAt: utc("2026-12-24T16:15"), disabled: false, endpointHash: "b04e6a91c27d3f58" },
    { id: refOf("push:laptop"), platform: "web" as const, createdAt: utc("2026-12-05T21:03"), lastSuccessAt: null, disabled: true, endpointHash: "19c8e2d47fa0b635" },
  ],
};
export const exportState = (status: "none" | "queued" | "running" | "ready") => ({
  ref: status === "none" ? null : refOf("export"),
  status,
  requestedAt: status === "none" ? null : status === "ready" ? isoAt(-days(1)) : isoAt(0),
  readyAt: status === "ready" ? isoAt(-days(1) + hours(0.1)) : null,
  expiresAt: status === "ready" ? isoAt(days(6)) : null,
  nextAllowedAt: status === "none" ? null : status === "ready" ? isoAt(0) : isoAt(days(1)),
});
export const EMAIL_MASKED = "k•••••••••••@example.com";
export const deletionPreview = (over: Record<string, unknown> = {}) => ({ username: ME.username, emailMasked: EMAIL_MASKED, counts: { games: LIBRARY.length, mistakes: 81, linkedAccounts: 2 }, membership: { active: true, inTrial: false, periodEnd: utc("2027-01-05T10:04"), managedBy: "web" }, blockers: [], ...over });
export const BLOCKS = [
  { username: "salty_sven", displayName: "salty_sven", avatarUrl: null, initials: "SA", blockedAt: utc("2026-12-11T21:40") },
  { username: "rematch_rick", displayName: "rematch_rick", avatarUrl: null, initials: "RE", blockedAt: utc("2026-12-03T17:05") },
];

// ── Linking accounts ───────────────────────────────────────────────────────────────────────────────────────────
export function lookup(provider: "chesscom" | "lichess", over: Partial<LookupData> = {}): LookupData {
  const a = account(provider);
  return {
    status: "found",
    profile: { username: a.username.toLowerCase(), displayUsername: a.username, name: null, avatarUrl: a.avatarUrl, countryCode: "GB", joinedAt: utc("2023-02-11T10:00"), title: null },
    ratings: a.ratings,
    headline: a.headline,
    totalRatedGames: Object.values(a.ratings).reduce((n, r) => n + (r?.games ?? 0), 0),
    ...over,
  };
}
export function preview(provider: "chesscom" | "lichess", linked = true): AccountPreviewData {
  const recent = LIBRARY.filter((g) => g.source === provider).slice(0, 5);
  return {
    provider,
    account: lookup(provider),
    recent: recent.map((g) => ({ result: g.result, opponentName: g.opponent.name, opponentRating: g.opponent.rating, openingName: g.opening?.name ?? null, timeClass: g.timeClass as "blitz", endedAt: g.playedAt })),
    linked,
  };
}

// ── PGN ────────────────────────────────────────────────────────────────────────────────────────────────────────
export function pgnOf(g: LibGame): string {
  const you = ME.username;
  const custom = g.pool.startPly > 0;
  const tags: [string, string][] = [
    ["Event", g.legend ? g.legend.title : g.tournament ? "Arena" : g.rated ? "Rated game" : "Casual game"],
    ["Site", "ReplayChess"],
    ["Date", g.playedAt.slice(0, 10).replaceAll("-", ".")],
    ["White", g.you === "w" ? you : g.opponent.name],
    ["Black", g.you === "b" ? you : g.opponent.name],
    ["Result", pgnResult(g)],
    ...(g.opening ? ([["ECO", g.opening.eco], ["Opening", g.opening.name]] as [string, string][]) : []),
    ...(custom ? ([["SetUp", "1"], ["FEN", g.pool.startFen]] as [string, string][]) : []),
  ];
  const first = Number(g.pool.startFen.split(" ")[5]);
  const black = g.pool.startFen.split(" ")[1] === "b" ? 1 : 0;
  const text = sansOf(g)
    .map((san, i) => ((i + black) % 2 === 0 ? `${first + (i + black) / 2}. ${san}` : i === 0 ? `${first}... ${san}` : san))
    .join(" ");
  return `${tags.map(([k, v]) => `[${k} "${v}"]`).join("\n")}\n\n${text} ${pgnResult(g)}\n`;
}
const sansOf = (g: LibGame): readonly string[] => g.replay.san;
