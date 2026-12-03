"use client";

// The Stats tab (phase-10 plan §4.1 states, §8.15; DR/V4ProfileStats): pool Segmented, the summary line, W/D/L, accuracy
// by phase against the band's ochre tick, Highlights and By colour (desktop and tablets). "< 5 games" and "phase
// pending" states as designed. Own page: ME-20 (all sources); others: PLY-4 (Replay games).
import { useEffect } from "react";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import type { PlayerStatsDTO, Pool } from "@repo/contracts/http/players";
import { Card } from "@/components/ui/card";
import { Segmented } from "@/components/ui/segmented";
import { cn } from "@/lib/utils";
import { COPY } from "./copy";
import { statsQuery } from "./data";
import { POOL_LABEL, SEGMENT_POOLS } from "./model";
import { trackProfile } from "./telemetry";

export function StatsPanel(props: { username: string; own: boolean; pool: Pool; onPool: (p: Pool) => void; demo?: PlayerStatsDTO }) {
  const q = useQuery({ ...statsQuery(props.username, props.pool, props.own), enabled: !props.demo, placeholderData: keepPreviousData });
  const s = props.demo ?? q.data;
  // §10.1 `profile_stats_viewed`: once per pool shown (the tab mounts when it is opened).
  const shownEnough = q.data && !q.isPlaceholderData ? q.data.enough : null;
  useEffect(() => {
    if (shownEnough !== null && !props.demo) trackProfile("profile_stats_viewed", { pool: props.pool, own: props.own, enough: shownEnough });
  }, [props.pool, shownEnough === null]); // eslint-disable-line react-hooks/exhaustive-deps -- one event per pool shown
  const pools = SEGMENT_POOLS.includes(props.pool) ? SEGMENT_POOLS : [...SEGMENT_POOLS, props.pool];
  return (
    <div className="flex flex-col gap-4" data-testid="profile-stats" aria-busy={q.isFetching}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-label text-cb-text-soft uppercase">{COPY.statsLast90(POOL_LABEL[props.pool])}</p>
        <Segmented
          aria-label="Stats pool"
          value={props.pool}
          onValueChange={(v) => props.onPool(v as Pool)}
          items={pools.map((p) => ({ value: p, label: POOL_LABEL[p] }))}
          data-testid="profile-stats-pool"
        />
      </div>
      {!s ? (
        q.isError ? (
          <p className="text-body text-cb-bad" role="alert">
            {COPY.tabError}
          </p>
        ) : (
          <div className="h-40 animate-rc-shimmer bg-cb-fill" aria-hidden />
        )
      ) : (
        <StatsBody s={s} dim={q.isPlaceholderData} own={props.own} username={props.username} />
      )}
    </div>
  );
}

function StatsBody({ s, dim, own, username }: { s: PlayerStatsDTO; dim: boolean; own: boolean; username: string }) {
  const phases = [
    ["Opening", s.phases.opening],
    ["Middlegame", s.phases.middlegame],
    ["Endgame", s.phases.endgame],
  ] as const;
  return (
    <div className={cn("pf-stats-grid", dim && "opacity-60")} data-testid="profile-stats-body" data-enough={s.enough}>
      <Card className="flex flex-col gap-4">
        {!s.enough ? <p className="text-body text-cb-text-soft" data-testid="profile-stats-empty">{COPY.statsEmpty}</p> : null}
        {s.statLine ? <p className="font-serif text-xl text-cb-text" data-testid="profile-statline">{s.statLine}</p> : null}
        <dl className="grid grid-cols-4 gap-2" data-testid="profile-stats-wdl">
          {(
            [
              [s.games, COPY.games],
              [s.wins, COPY.wins],
              [s.draws, COPY.draws],
              [s.losses, COPY.losses],
            ] as const
          ).map(([n, label]) => (
            <div key={label}>
              <dd className="font-serif text-2xl text-cb-text">{n}</dd>
              <dt className="text-label text-cb-text-soft uppercase">{label}</dt>
            </div>
          ))}
        </dl>
        <div>
          <p className="text-label text-cb-text-soft uppercase">
            {COPY.accuracyByPhase}
            {s.band ? ` · ${own ? "YOU" : username.toUpperCase()} · ${s.band.label.toUpperCase()}` : ""}
          </p>
          <ul className="mt-2 flex flex-col gap-3" data-testid="profile-phases">
            {phases.map(([label, p]) => (
              <li key={label} className="grid grid-cols-[6.5rem_minmax(0,1fr)_5rem] items-center gap-3">
                <span className="text-ui text-cb-text">{label}</span>
                <span className="relative h-2 bg-cb-fill" aria-hidden>
                  {p.you !== null ? <span className="absolute inset-y-0 left-0 bg-cb-text" style={{ width: `${Math.max(0, Math.min(100, p.you))}%` }} /> : null}
                  {p.band !== null ? <span className="absolute -inset-y-1 w-0.5 bg-cb-warn" style={{ left: `${Math.max(0, Math.min(100, p.band))}%` }} /> : null}
                </span>
                <span className="text-right text-ui text-cb-text">
                  {p.you === null ? (s.pendingAnalysis > 0 ? COPY.analysing(s.pendingAnalysis) : "—") : `${Math.round(p.you)}`}
                  {p.band !== null ? <span className="text-cb-text-soft"> / {Math.round(p.band)}</span> : null}
                </span>
              </li>
            ))}
          </ul>
          {s.band ? <p className="mt-2 text-ui text-cb-text-soft">{COPY.bandNote(s.band.label)}</p> : null}
        </div>
      </Card>
      <div className="flex flex-col gap-4">
        <Card className="flex flex-col gap-2" data-testid="profile-highlights">
          <h2 className="font-serif text-xl text-cb-text">{COPY.highlights}</h2>
          <Highlight k={COPY.highest} v={s.highlights.highest ? String(s.highlights.highest.rating) : "—"} />
          <Highlight
            k={COPY.bestWin}
            v={s.highlights.bestWin ? `${s.highlights.bestWin.opponent} ${s.highlights.bestWin.rating}` : "—"}
            d={s.highlights.bestWin?.title ?? null}
          />
          <Highlight k={COPY.bestStreak} v={s.highlights.bestStreak ? `${s.highlights.bestStreak.n}` : "—"} />
          <Highlight k={COPY.avgOpponent} v={s.highlights.avgOpponent !== null ? String(s.highlights.avgOpponent) : "—"} />
        </Card>
        <Card className="pf-desktop-only flex flex-col gap-2" data-testid="profile-bycolour">
          <h2 className="font-serif text-xl text-cb-text">{COPY.byColour}</h2>
          <p className="text-ui text-cb-text-soft">{own ? COPY.byColourNote : COPY.byColourNoteOther}</p>
          <Highlight k={COPY.white} v={s.byColour.whiteScorePct !== null ? `${s.byColour.whiteScorePct}%` : "—"} />
          <Highlight k={COPY.black} v={s.byColour.blackScorePct !== null ? `${s.byColour.blackScorePct}%` : "—"} />
        </Card>
      </div>
    </div>
  );
}

function Highlight({ k, v, d }: { k: string; v: string; d?: string | null }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-cb-border py-1.5 last:border-b-0">
      <span className="text-ui text-cb-text-soft">{k}</span>
      <span className="truncate text-right text-body text-cb-text">
        {v}
        {d ? <span className="ml-2 text-ui text-cb-text-soft">{d}</span> : null}
      </span>
    </div>
  );
}
