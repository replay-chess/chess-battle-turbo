"use client";
// The pairing card (phase-12 plan §4.4 "Pairing card states", §5.4): always on screen (pinned at the bottom on phones),
// so Find Match is always reachable. States come from the arena store (arenaStore.ts) and the overlays:
//   idle            [Find Match] (F) + the streak line          searching   spinner, "Finding an opponent near 1184 · 0:07"
//   matched         "vs martin_k 1212", "You play White · study starts in 0:05", [Go to Game →] (Enter)
//   in_game         "You're playing opposite_sq", move and clock, [Return to Game]
//   not_participant "You're watching. Late entries are open until 19:50." + [Join the Arena]
// Overlays: maintenance (Find Match disabled, the banner describes it), ending soon (banner, Find Match stays), arena
// closed (`finishing`: Find Match hidden), socket not live (disabled, "Needs a connection"; a running search reads
// "Reconnecting… your search resumes"), and the search-ended banners.
import Link from "next/link";
import { ArrowRight, Play } from "lucide-react";
import type { PersonLite } from "@repo/contracts/http/tournaments";
import { Avatar } from "@/components/ui/avatar";
import { Banner } from "@/components/ui/banner";
import { Button, buttonVariants } from "@/components/ui/button";
import type { ArenaBanner } from "../arenaStore";
import { mmss, streakLine, TOURNAMENT_BUTTONS as B, TOURNAMENT_COPY as C, TOURNAMENT_HEADINGS as H } from "../copy";

export const SLOW_SEARCH_MS = 60_000;

export type PairingView = "idle" | "searching" | "matched" | "in_game" | "not_participant";

export type PairingCardProps = {
  view: PairingView;
  meLine: string;
  streak: number;
  fire: boolean;
  /** The viewer's pool rating ("near 1184"). */
  rating: number | null;
  /** Searching: ms since the pool entry's `since`. */
  searchingMs: number;
  /** Matched: the opponent, colour and ms left on the card's count. */
  match?: { opponent: PersonLite; color: "w" | "b"; leftMs: number; gameRef: string } | null;
  /** In a game: who, the move number and the viewer's clock when known. */
  game?: { opponentName: string | null; move: number | null; clockMs: number | null; gameRef: string } | null;
  /** Spectator: the late-entry deadline label ("19:50"), or null when registration is closed. */
  lateUntil?: string | null;
  endingSoon: boolean;
  /** `finishing`: past `endsAt`; Find Match is hidden. */
  closed: boolean;
  maintenance: boolean;
  /** The socket is not live (or the viewer has no socket). */
  offline: boolean;
  /** A `rate_limited` refusal: Find Match is disabled until its `retryAfterMs` has passed (plan §5.4). */
  cooldown?: boolean;
  banner?: ArenaBanner | null;
  /** The final score for the `ended` banner. */
  finalScore?: number | null;
  joinBusy?: boolean;
  /** Join the Arena: an action (member) or a link (signed out → sign-in, lapsed → the paywall). */
  join?: { href: string; label: string } | { onJoin: () => void; label: string };
  onFind?: () => void;
  onCancel?: () => void;
  onGo?: () => void;
  onDismissBanner?: () => void;
};

const bannerText = (b: ArenaBanner, score: number | null | undefined) =>
  b === "ended" ? C.searchEnded.ended(score ?? null) : b === "moved" ? C.searchEnded.moved : C.searchEnded.removed;

export function PairingCard(p: PairingCardProps) {
  const title = p.view === "not_participant" ? H.spectating : p.view === "in_game" ? H.yourGame : H.nextPairing;
  const findDisabled = p.offline || p.maintenance || !!p.cooldown;
  const describedBy = p.maintenance ? "tn-pair-maint" : p.offline ? "tn-pair-offline" : p.cooldown ? "tn-pair-cool" : undefined;
  return (
    <section className="tn-card tn-pair" aria-labelledby="tn-pr-h" data-testid="pairing-card" data-view={p.view}>
      <div className="tn-row-gap" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
        <h2 id="tn-pr-h" className="tn-lbl">
          {title}
        </h2>
        <span className="tn-mono tn-soft" style={{ fontSize: "0.75rem" }} data-testid="pairing-me">
          {p.meLine}
        </span>
      </div>

      {p.maintenance ? (
        <Banner tone="warn" data-testid="pairing-maintenance">
          <span id="tn-pair-maint">{C.maintenance}</span>
        </Banner>
      ) : p.closed ? (
        <Banner tone="info" data-testid="pairing-closed">
          {C.arenaClosed}
        </Banner>
      ) : p.endingSoon && (p.view === "idle" || p.view === "searching") ? (
        <Banner tone="warn" data-testid="pairing-ending">
          {C.endingSoon}
        </Banner>
      ) : null}
      {p.banner && p.view === "idle" ? (
        <Banner tone="info" onDismiss={p.onDismissBanner} dismissLabel="Dismiss" data-testid="pairing-banner">
          {bannerText(p.banner, p.finalScore)}
        </Banner>
      ) : null}
      {p.offline ? (
        <span id="tn-pair-offline" className="sr-only">
          {C.needsConnection}
        </span>
      ) : null}
      {p.cooldown && !p.offline && !p.maintenance ? (
        <span id="tn-pair-cool" className="sr-only">
          {C.findRateLimited}
        </span>
      ) : null}

      {p.view === "idle" && !p.closed ? (
        <div className="tn-pair__row">
          <Button
            className="tn-pair__find"
            iconStart={<Play aria-hidden="true" />}
            disabled={findDisabled}
            aria-describedby={describedBy}
            aria-keyshortcuts="F"
            onClick={p.onFind}
            data-testid="find-match"
          >
            {B.findMatch}
          </Button>
          <span className="tn-pair__note">{streakLine(p.streak, p.fire)}</span>
        </div>
      ) : null}

      {p.view === "searching" ? (
        <div className="tn-pair__row" role="status" data-testid="pairing-searching">
          <span className="tn-spin" aria-hidden="true" />
          <span style={{ flex: "1 1 auto", minWidth: 0 }}>
            {p.offline ? C.reconnectingSearch : C.searching(p.rating, mmss(p.searchingMs))}
            {!p.offline && p.searchingMs >= SLOW_SEARCH_MS ? (
              <span className="tn-soft tn-small" style={{ display: "block" }}>
                {C.searchingSlow}
              </span>
            ) : null}
          </span>
          <Button variant="secondary" disabled={p.offline} aria-describedby={describedBy} aria-keyshortcuts="Escape F" onClick={p.onCancel} data-testid="cancel-search">
            {B.cancelSearch}
          </Button>
        </div>
      ) : null}

      {p.view === "matched" && p.match ? (
        <div className="tn-pair__row" data-testid="pairing-matched">
          <Avatar name={p.match.opponent.displayName} src={p.match.opponent.avatarUrl} size={36} seed={p.match.opponent.ref ?? p.match.opponent.displayName} className="size-11" />
          <span style={{ display: "flex", flexDirection: "column", flex: "1 1 180px", minWidth: 0 }}>
            <span style={{ fontWeight: 500 }}>
              {C.matchedVs(p.match.opponent.displayName)}{" "}
              {p.match.opponent.rating ? <span className="tn-mono tn-soft" style={{ fontSize: "0.75rem" }}>{p.match.opponent.rating}</span> : null}
            </span>
            <span className="tn-soft tn-small" role="timer" aria-live="off">
              {C.matchedLine(p.match.color, mmss(p.match.leftMs))}
            </span>
          </span>
          <Button iconEnd={<ArrowRight aria-hidden="true" />} onClick={p.onGo} aria-keyshortcuts="Enter" data-testid="go-to-game">
            {B.goToGame}
          </Button>
        </div>
      ) : null}

      {p.view === "in_game" && p.game ? (
        <div className="tn-pair__row" data-testid="pairing-in-game">
          {p.game.opponentName ? <Avatar name={p.game.opponentName} size={36} className="size-11" /> : null}
          <span style={{ display: "flex", flexDirection: "column", flex: "1 1 180px", minWidth: 0 }}>
            <span style={{ fontWeight: 500 }}>{p.game.opponentName ? C.inGameTitle(p.game.opponentName) : H.yourGame}</span>
            <span className="tn-soft tn-small">{C.inGameLine(p.game.move, p.game.clockMs === null ? null : mmss(p.game.clockMs))}</span>
          </span>
          <Link className={buttonVariants({ variant: "primary" })} href={`/game/${p.game.gameRef}`} data-testid="return-to-game">
            {B.returnToGame}
          </Link>
        </div>
      ) : null}

      {p.view === "not_participant" ? (
        <div className="tn-pair__row" data-testid="pairing-spectator">
          <span style={{ flex: "1 1 200px" }}>{p.lateUntil ? C.watchingLate(p.lateUntil) : C.watchingClosed}</span>
          {p.lateUntil && p.join ? (
            "href" in p.join ? (
              <Link className={buttonVariants({ variant: "primary" })} href={p.join.href} data-testid="join-arena">
                {p.join.label}
              </Link>
            ) : (
              <Button loading={p.joinBusy} onClick={p.join.onJoin} data-testid="join-arena">
                {p.join.label}
              </Button>
            )
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
