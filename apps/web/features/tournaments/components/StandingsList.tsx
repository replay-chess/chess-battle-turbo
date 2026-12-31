"use client";
// Standings (phase-12 plan §4.4 "Standings", §4.8 "Final standings"): columns #, avatar + name (+ the 2× FireBadge),
// GP, PTS. The viewer's row is highlighted and named "knightowl_88 (you)"; when the viewer is outside the loaded rows a
// pinned "you" row shows under the header. The list is `aria-live=off`; a separate polite line announces the viewer's
// own rank only. Over 200 rows it virtualises (LongList, next/dynamic).
import type { StandingRow } from "@repo/contracts/http/tournaments";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { InfoButton } from "@/components/ui/info-button";
import { rankAnnouncement, standingsHeading, TOURNAMENT_BUTTONS as B, TOURNAMENT_COPY as C, TOURNAMENT_HEADINGS as H } from "../copy";
import { FireBadge } from "./FireBadge";
import { LongList } from "./LongList";

export type StandingsListProps = {
  rows: StandingRow[];
  total: number;
  meRef: string | null;
  /** The viewer's row when it is not among `rows` (TOU-7 `me.row`): pinned under the header. */
  myRow?: StandingRow | null;
  final?: boolean;
  live?: boolean;
  /** Signed out: "Sign in to follow the arena live" under the heading. */
  signInLine?: boolean;
  /** A failed refetch keeps the rows: "Couldn't refresh standings" + Retry. */
  refreshFailed?: boolean;
  onRetry?: () => void;
  onEndReached?: () => void;
  className?: string;
};

function Row({ r, me, pinned, final }: { r: StandingRow; me: boolean; pinned?: boolean; final?: boolean }) {
  return (
    <div className="tn-srow" role="listitem" data-me={me ? "" : undefined} data-pinned={pinned ? "" : undefined} data-testid="standing-row" data-rank={r.rank}>
      <span className="tn-num tn-soft">{r.rank}</span>
      <Avatar name={r.player.displayName} src={r.player.avatarUrl} size={28} seed={r.player.ref ?? r.player.displayName} />
      <span className="tn-row-gap" style={{ gap: 6 }}>
        <span className="tn-clamp">{r.player.displayName}</span>
        {/* "(you)" never truncates with a long name (verify-1-cycle-2 UI 8: "knightowl_88 (y…" at 150 %). */}
        {me ? <span style={{ flex: "none" }}>{` ${H.you}`}</span> : null}
        {/* The 2× badge is a live state (the next win doubles): it means nothing once the arena is over (verify-1-cycle-2 UI 10). */}
        {r.fire && !final ? <FireBadge /> : null}
      </span>
      <span className="tn-num tn-soft tn-r">{r.games}</span>
      <span className="tn-num tn-r" style={{ fontWeight: 500 }}>
        {r.score}
      </span>
    </div>
  );
}

export function StandingsList(p: StandingsListProps) {
  const myLoaded = p.meRef ? p.rows.some((r) => r.player.ref === p.meRef) : false;
  const pinned = !myLoaded && p.myRow ? p.myRow : null;
  const myRank = p.myRow?.rank ?? p.rows.find((r) => r.player.ref === p.meRef)?.rank ?? null;
  return (
    <section className={p.className ? `tn-card tn-standings ${p.className}` : "tn-card tn-standings"} aria-labelledby="tn-st-h" data-testid="standings">
      <div className="tn-sechead">
        <span className="tn-row-gap" style={{ gap: 4 }}>
          <h2 id="tn-st-h" className="tn-lbl">
            {standingsHeading(p.total, p.final)}
          </h2>
          {p.final ? (
            <InfoButton label="How ties are broken" data-testid="standings-ties">
              {C.tieBreak}
            </InfoButton>
          ) : null}
        </span>
        {p.final ? (
          <span className="tn-mono tn-soft" style={{ fontSize: "0.6875rem" }}>
            {H.final}
          </span>
        ) : p.live ? (
          <span className="tn-live">
            <span className="tn-ldot" aria-hidden="true" />
            {H.live}
          </span>
        ) : null}
      </div>
      <div>
        {p.signInLine ? <p className="tn-p tn-soft tn-small" style={{ padding: "6px 14px" }}>{C.signInToFollow}</p> : null}
        {p.refreshFailed ? (
          <p className="tn-p tn-small tn-row-gap" role="alert" style={{ padding: "4px 14px", color: "var(--cb-bad)" }}>
            {C.standingsRefreshFailed}
            <Button variant="text" size="sm" onClick={p.onRetry}>
              {B.tryAgain}
            </Button>
          </p>
        ) : null}
        <div className="tn-srow" data-head="" aria-hidden="true">
          <span>#</span>
          <span />
          <span>PLAYER</span>
          <span className="tn-r">GP</span>
          <span className="tn-r">PTS</span>
        </div>
        {pinned ? (
          <div role="list" aria-label="Your place">
            <Row r={pinned} me pinned final={p.final} />
          </div>
        ) : null}
      </div>
      <LongList
        count={p.rows.length}
        rowHeight={52}
        label={p.final ? "Final standings" : "Standings"}
        onEndReached={p.onEndReached}
        renderRow={(i) => {
          const r = p.rows[i]!;
          return <Row key={r.player.ref ?? `d-${r.rank}`} r={r} me={r.player.ref !== null && r.player.ref === p.meRef} final={p.final} />;
        }}
      />
      {p.final ? null : (
        <p className="sr-only" role="status" aria-live="polite" data-testid="my-rank-live">
          {rankAnnouncement(myRank)}
        </p>
      )}
    </section>
  );
}
