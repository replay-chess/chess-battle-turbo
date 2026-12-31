"use client";
// The lobby's players (phase-12 plan §4.3 "Player list"): ordered by seed (the server's order), the viewer pinned
// first, tags HOST / YOU / JUST JOINED (green, from `tournament:player_joined`, fades after 6 s). Over 200 rows the
// list virtualises (LongList). The live region announces joins only, never the initial render.
import type { ParticipantRow } from "@repo/contracts/http/tournaments";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { playersHeading, seedLine, TOURNAMENT_BUTTONS as B, TOURNAMENT_COPY as C, TOURNAMENT_HEADINGS as H } from "../copy";
import { LongList } from "./LongList";

export type LobbyPlayerListProps = {
  rows: ParticipantRow[];
  players: number;
  cap: number | null;
  meRef: string | null;
  hostRef: string | null;
  /** player ref → when it joined (client clock), from the room's `player_joined`. */
  justJoined: Record<string, number>;
  now: number;
  joined: boolean;
  seed: number | null;
  canLeave: boolean;
  leaving?: boolean;
  onLeave?: () => void;
  onEndReached?: () => void;
  /** The polite line: the last join, never the initial render. */
  announcement?: string;
  live?: boolean;
};

const JUST_MS = 6_000;

export function LobbyPlayerList(p: LobbyPlayerListProps) {
  const mine = p.meRef ? p.rows.find((r) => r.player.ref === p.meRef) : undefined;
  const rows = mine ? [mine, ...p.rows.filter((r) => r !== mine)] : p.rows;
  return (
    <section className="tn-card tn-players" aria-labelledby="tn-pl-h" data-testid="lobby-players">
      <div className="tn-sechead">
        <h2 id="tn-pl-h" className="tn-lbl">
          {playersHeading(p.players, p.cap)}
        </h2>
        {p.live ? (
          <span className="tn-live">
            <span className="tn-ldot" aria-hidden="true" />
            {H.live}
          </span>
        ) : null}
      </div>
      <LongList
        count={rows.length}
        rowHeight={52}
        label={H.players}
        onEndReached={p.onEndReached}
        renderRow={(i) => {
          const r = rows[i]!;
          const me = r.player.ref !== null && r.player.ref === p.meRef;
          const host = r.tags.includes("host") || (r.player.ref !== null && r.player.ref === p.hostRef);
          const at = r.player.ref ? p.justJoined[r.player.ref] : undefined;
          const fresh = !me && at !== undefined && p.now - at < JUST_MS;
          const tag = me ? (host ? C.tagHost : C.tagYou) : host ? C.tagHost : fresh ? C.justJoined : "";
          return (
            <div key={r.player.ref ?? `d-${r.seed}`} className="tn-prow" role="listitem" data-me={me ? "" : undefined} data-new={fresh ? "" : undefined} data-testid="lobby-player">
              <Avatar name={r.player.displayName} src={r.player.avatarUrl} size={32} seed={r.player.ref ?? r.player.displayName} />
              <span className="tn-clamp">
                {me ? `${r.player.displayName} ${H.you}` : r.player.displayName}{" "}
                {r.player.rating ? <span className="tn-mono tn-soft" style={{ fontSize: "0.75rem" }}>{r.player.rating}</span> : null}
              </span>
              <span className="tn-tag" data-kind={me ? "you" : fresh ? "new" : undefined}>
                {tag}
              </span>
            </div>
          );
        }}
      />
      <p className="sr-only" role="status" aria-live="polite">
        {p.announcement ?? ""}
      </p>
      <div className="tn-foot">
        <span className="tn-soft tn-small" data-testid="lobby-me-line">
          {p.joined ? seedLine(p.seed, p.players) : C.notJoinedFooter}
        </span>
        {p.joined && p.canLeave ? (
          <Button variant="text" className="text-cb-bad" loading={p.leaving} onClick={p.onLeave} data-testid="lobby-leave">
            {B.leave}
          </Button>
        ) : null}
      </div>
    </section>
  );
}
