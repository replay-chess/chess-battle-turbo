// Client derivations for the tournament screens (phase-12 plan §4.1–4.4, §5.2–5.4, §8.4, §8.6). Pure: the screens pass
// `now` from the shared ticker (useNow) and the server offset, so a phase pill flips at the boundary without a fetch.
// Imports only zod-free modules: the domain's pure `phase`/`slot` files and the contracts' plain half (AP-12).
import { derivePhase, joinStateOf, type JoinState, type TournamentPhase, type TournamentStatus } from "@repo/domain/tournaments/phase";
import { slotAt } from "@repo/domain/tournaments/slot";
import { isInviteCode, normalizeInviteCode, tournamentJoinPath, tournamentPath, tournamentResultsPath } from "@repo/contracts/http/tournaments.plain";
import type {
  MyTournamentItem,
  MyTournamentState,
  PositionView,
  TournamentCard,
  TournamentDetail,
} from "@repo/contracts/http/tournaments";
import { TOURNAMENT_BUTTONS as B } from "./copy";

export type ListTab = "live" | "upcoming" | "finished";
export const LIST_TABS: readonly ListTab[] = ["live", "upcoming", "finished"];

/** The stored status behind a phase the server sent (the inverse of `derivePhase` for the status part). */
export function statusOfPhase(phase: TournamentPhase): TournamentStatus {
  switch (phase) {
    case "upcoming":
    case "lobby":
      return "LOBBY";
    case "live":
    case "finishing":
      return "ACTIVE";
    case "finished":
      return "COMPLETED";
    case "cancelled":
      return "CANCELLED";
  }
}

type Timed = Pick<TournamentCard, "phase" | "startsAt" | "lobbyOpensAt" | "endsAt">;

/** The displayed phase at `now` (the server's phase re-derived from the card's times, §5.2 step 4). */
export function displayPhase(card: Timed, now: number): TournamentPhase {
  return derivePhase({ status: statusOfPhase(card.phase), lobbyOpensAt: card.lobbyOpensAt, endsAt: card.endsAt, startsAt: card.startsAt }, now);
}

/** The join state at `now` (§8.4), from a card (TOU-12 answers it too; this re-derives it on the ticker). */
export function displayJoinState(card: TournamentCard, now: number): JoinState {
  return joinStateOf(
    {
      status: statusOfPhase(card.phase),
      lobbyOpensAt: card.lobbyOpensAt,
      endsAt: card.endsAt,
      startsAt: card.startsAt,
      lateJoinUntil: card.lateJoinUntil,
      participantCount: card.players,
      maxParticipants: card.cap,
    },
    now,
  );
}

/** The next moment a row's displayed phase changes (lobby opens, or the end of a live arena), or null. */
export function nextBoundary(cards: readonly Timed[], now: number): number | null {
  let best: number | null = null;
  for (const c of cards) {
    const phase = displayPhase(c, now);
    const at = phase === "upcoming" ? Date.parse(c.lobbyOpensAt) : phase === "live" && c.endsAt ? Date.parse(c.endsAt) : null;
    if (at !== null && at > now && (best === null || at < best)) best = at;
  }
  return best;
}

/** The default tab (§4.0): `live` when any tournament is live, else `upcoming`. */
export function defaultTab(counts: { live: number; upcoming: number; finished: number } | undefined): ListTab {
  return counts && counts.live > 0 ? "live" : "upcoming";
}

/** `?tab=` → a tab (anything else: null, so the page picks the default). */
export function parseTab(raw: string | null | undefined): ListTab | null {
  return raw === "live" || raw === "upcoming" || raw === "finished" ? raw : null;
}

export type ListRow = { card: TournamentCard; registered: boolean };

/**
 * TOU-1 rows merged with TOU-13 (§5.2 step 2): "YOU'RE IN" by slug, and the invite-only tournaments the viewer is in
 * (unlisted, D12-8) inserted into their tab by start time. TOU-1 itself never depends on the viewer.
 */
export function mergeMine(rows: readonly TournamentCard[], mine: readonly MyTournamentItem[] | undefined, tab: ListTab, now: number): ListRow[] {
  const mineBySlug = new Map((mine ?? []).map((m) => [m.slug, m]));
  const out: ListRow[] = rows.map((card) => ({ card, registered: mineBySlug.has(card.slug) }));
  const listed = new Set(rows.map((r) => r.slug));
  for (const m of mine ?? []) {
    if (!m.card || listed.has(m.slug)) continue;
    const phase = displayPhase(m.card, now);
    const t = phase === "live" || phase === "finishing" ? "live" : phase === "finished" ? "finished" : phase === "cancelled" ? null : "upcoming";
    if (t !== tab) continue;
    out.push({ card: m.card, registered: true });
  }
  const key = (c: TournamentCard) => (tab === "finished" ? -Date.parse(c.finishedAt ?? c.startsAt) : Date.parse(c.startsAt));
  if (out.length > rows.length) out.sort((a, b) => key(a.card) - key(b.card));
  return out;
}

export type Cta = { label: string; href: string; kind: "enter" | "lobby" | "join" | "results" | "none" };

/** The aside CTA by phase (§4.1 "Aside CTA by phase"). */
export function asideCta(card: TournamentCard, phase: TournamentPhase, registered: boolean): Cta {
  switch (phase) {
    case "live":
    case "finishing":
      return { label: B.enterArena, href: tournamentPath(card.slug), kind: "enter" };
    case "lobby":
      return { label: B.openLobby, href: tournamentPath(card.slug), kind: "lobby" };
    case "upcoming":
      return registered
        ? { label: B.openLobby, href: tournamentPath(card.slug), kind: "lobby" }
        : { label: B.join, href: tournamentJoinPath(card.slug), kind: "join" };
    case "finished":
      return { label: B.seeResults, href: tournamentResultsPath(card.slug), kind: "results" };
    case "cancelled":
      return { label: B.allTournaments, href: "/tournaments", kind: "none" };
  }
}

/** The aside's secondary link (§4.1): live → the top game (or the board view), finished → past results. */
export function asideSecondary(card: TournamentCard, phase: TournamentPhase, topGameRef: string | null): { label: string; href: string } | null {
  if (phase === "live" || phase === "finishing") {
    return { label: B.watchTopBoard, href: topGameRef ? `/game/${topGameRef}?spectate=1` : `${tournamentPath(card.slug)}?view=board` };
  }
  if (phase === "finished") return { label: B.seePastResults, href: "/tournaments?tab=finished" };
  return null;
}

/** The position in play at `now` (§8.6; the lobby shows slot 0). */
export function currentPosition(t: Pick<TournamentDetail, "positions" | "startedAt" | "durationMinutes">, now: number): PositionView {
  const i = slotAt({ startedAt: t.startedAt, durationMinutes: t.durationMinutes, positionsCount: t.positions.length }, now);
  return t.positions.find((p) => p.order === i) ?? t.positions[0]!;
}

/** "Opera Game, Paris 1858" → "Opera Game" (the live eyebrow's short slot label). */
export function shortSlotLabel(label: string): string {
  return label.split(",")[0]!.trim();
}

// ── Screen states ──────────────────────────────────────────────────────────────────────────────────────────────────

export const JOIN_VIEW_STATES = [
  "default",
  "starting_soon",
  "joining",
  "joined",
  "late_entry",
  "closed",
  "full",
  "paywalled",
  "trial",
  "signed_out",
  "not_found",
  "error",
  "paused",
  "loading",
] as const;
export type JoinViewState = (typeof JOIN_VIEW_STATES)[number];

export type ViewerKind = "signed_out" | "member" | "lapsed" | "trial_eligible";

/**
 * The join card's initial state (§5.3 step 1), decided on the server from TOU-12, the viewer and TOU-7, and again on
 * the client when the countdown crosses a boundary.
 */
export function joinViewState(input: { joinState: JoinState | "not_found"; viewer: ViewerKind; me: Pick<MyTournamentState, "participant"> | null }): JoinViewState {
  const { joinState, viewer, me } = input;
  if (joinState === "not_found" || joinState === "cancelled") return "not_found";
  if (me?.participant) return "joined";
  if (joinState === "full") return "full";
  if (joinState === "closed") return "closed";
  if (viewer === "signed_out") return "signed_out";
  if (viewer === "lapsed") return "paywalled";
  if (viewer === "trial_eligible") return "trial";
  if (joinState === "late_entry") return "late_entry";
  return joinState === "starting_soon" ? "starting_soon" : "default";
}

export const LOBBY_VIEW_STATES = ["joined", "not_joined", "host", "started"] as const;
export type LobbyViewState = (typeof LOBBY_VIEW_STATES)[number];

export function lobbyViewState(me: Pick<MyTournamentState, "participant" | "isHost"> | null, started: boolean): LobbyViewState {
  if (started) return "started";
  if (me?.isHost) return "host";
  return me?.participant ? "joined" : "not_joined";
}

export const ARENA_VIEW_STATES = ["idle", "searching", "matched", "in_game", "ending_soon", "not_participant"] as const;
export type ArenaViewState = (typeof ARENA_VIEW_STATES)[number];

export const RESULTS_VIEW_STATES = ["default", "no_games", "watcher"] as const;
export type ResultsViewState = (typeof RESULTS_VIEW_STATES)[number];

export const LIST_VIEW_STATES = ["default", "loading", "empty", "error", "free", "trial", "signed_out"] as const;
export type ListViewState = (typeof LIST_VIEW_STATES)[number];

// ── The invite paste dialog (§4.1 `InvitePasteDialog`) ─────────────────────────────────────────────────────────────

/**
 * Where a pasted link or code leads: a full URL or a path `/t/<slug>/join?c=&i=`, a short share link
 * `/join-tournament/<code>?i=`, or a bare 8-character code. Null for anything else. Only same-site paths come out.
 */
export function inviteTarget(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  const bare = normalizeInviteCode(text);
  if (isInviteCode(bare)) return `/join-tournament/${bare}`;
  let url: URL;
  try {
    url = new URL(text, "https://invite.local");
  } catch {
    return null;
  }
  const join = url.pathname.match(/^\/t\/([a-z0-9-]{3,80})(?:\/join)?\/?$/);
  if (join) {
    const code = url.searchParams.get("c");
    const tag = url.searchParams.get("i");
    const c = code ? normalizeInviteCode(code) : null;
    return tournamentJoinPath(join[1]!, c && isInviteCode(c) ? c : null, tag && tag.length <= 64 ? tag : null);
  }
  const share = url.pathname.match(/^\/join-tournament\/([^/]+)\/?$/);
  if (share) {
    const c = normalizeInviteCode(decodeURIComponent(share[1]!));
    if (!isInviteCode(c)) return null;
    const tag = url.searchParams.get("i");
    return tag && tag.length <= 64 ? `/join-tournament/${c}?i=${encodeURIComponent(tag)}` : `/join-tournament/${c}`;
  }
  return null;
}

/** The URL with `autojoin=1` (the return target after sign-in or checkout, §5.3 step 4). */
export function withAutojoin(path: string): string {
  return path.includes("?") ? `${path}&autojoin=1` : `${path}?autojoin=1`;
}
