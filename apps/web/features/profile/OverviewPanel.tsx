"use client";

// The Overview tab (phase-10 plan §4.1-§4.3; DR/V4Profile tab overview): left 7/12 the Rating module (pool Segmented +
// a hand-written SVG chart with a peak marker, `role=img` + a visually hidden table) and Recent games (6 compact rows);
// right 5/12 Strengths (own), the head-to-head card (another player, member viewer) or the guest's trial card, and the
// Milestones strip. `new_user` and `not_linked` states as designed. Phones: Rating, "See weakness profile", Recent.
import Link from "next/link";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import type { GameRowDTO } from "@repo/contracts/http/games";
import type { MilestoneItem, PlayerPublic, PlayerViewer, Pool, RatingHistory } from "@repo/contracts/http/players";
import { MiniBoard } from "@/components/board/MiniBoard";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Segmented } from "@/components/ui/segmented";
import { cn } from "@/lib/utils";
import { COPY } from "./copy";
import { ratingHistoryQuery } from "./data";
import { chartPoints, distinctInstants, gameHref, h2hLine, POOL_LABEL, RESULT_WORD, SEGMENT_POOLS, signed, type ProfileMode } from "./model";
import { trackProfile } from "./telemetry";

export type OverviewPanelProps = {
  body: PlayerPublic;
  mode: ProfileMode;
  viewer: PlayerViewer | null;
  pool: Pool;
  onPool: (pool: Pool) => void;
  onGamesTab: () => void;
  onMilestonesTab: () => void;
  /** Demo routes: no fetching (the body's history only). */
  static?: boolean;
};

export function OverviewPanel({ body, mode, viewer, pool, onPool, onGamesTab, onMilestonesTab, static: isStatic }: OverviewPanelProps) {
  const overview = body.overview;
  const own = mode === "own";
  const seeded = overview && overview.defaultPool === pool ? overview.ratingHistory : null;
  const history = useQuery({
    ...ratingHistoryQuery(body.player.username, pool, own),
    enabled: !isStatic && !(overview && overview.defaultPool === pool),
    placeholderData: keepPreviousData,
  });
  const series: RatingHistory | null = seeded ?? history.data ?? null;
  if (!overview) return null;
  const newUser = body.states.newUser;
  return (
    <div className="pf-overview" data-testid="profile-overview" data-state={newUser ? "new_user" : body.states.notLinked && own ? "not_linked" : "default"}>
      <div className="pf-col-main flex min-w-0 flex-col gap-4">
        <RatingModule body={body} pool={pool} onPool={onPool} series={series} dim={history.isPlaceholderData} newUser={newUser} />
        {own ? (
          <Link href="/train/weakness" className="pf-phone-only tap-target text-ui text-cb-text underline underline-offset-4" data-testid="profile-weakness-link">
            {COPY.seeWeakness}
          </Link>
        ) : null}
        <RecentGames rows={overview.recentGames} mode={mode} total={body.player.gamesTotal ?? 0} onAll={onGamesTab} newUser={newUser} />
      </div>
      <div className="pf-col-side flex min-w-0 flex-col gap-4">
        {own ? <StrengthsCard body={body} /> : null}
        {mode === "other" && viewer?.h2h ? <H2HCard name={body.player.displayName} h2h={viewer.h2h} /> : null}
        {mode === "guest" ? <GuestPlayCard username={body.player.username} /> : null}
        {own && body.states.notLinked ? (
          <Card className="flex flex-col gap-3" data-testid="profile-not-linked">
            <p className="font-serif text-xl text-cb-text">{COPY.bringHistory}</p>
            <p className="text-body text-cb-text-soft">{COPY.bringHistoryBody}</p>
            <div>
              <Button asChild variant="secondary">
                <Link href="/settings/connected">{COPY.linkAccount}</Link>
              </Button>
            </div>
          </Card>
        ) : null}
        <MilestonesStrip items={overview.milestones} onAll={onMilestonesTab} />
      </div>
    </div>
  );
}

// ── Rating module ────────────────────────────────────────────────────────────────────────────────────────────────
const CHART_W = 600;
const CHART_H = 150;

function RatingModule(props: { body: PlayerPublic; pool: Pool; onPool: (p: Pool) => void; series: RatingHistory | null; dim: boolean; newUser: boolean }) {
  const { body, pool, series } = props;
  const current = body.player.ratings[pool];
  const pools = SEGMENT_POOLS.includes(pool) ? SEGMENT_POOLS : [...SEGMENT_POOLS, pool];
  const pts = series ? chartPoints(series.points, CHART_W, CHART_H) : null;
  const empty = !series || series.points.length < 2 || props.newUser;
  return (
    <Card className="flex flex-col gap-3" data-testid="profile-rating">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-label text-cb-text-soft uppercase">{COPY.rating}</p>
          <p className="font-serif text-3xl text-cb-text" data-testid="profile-rating-now">
            {current ? `${current.rating}${current.provisional ? "?" : ""}` : "—"}
            <span className="ml-3 align-middle font-sans text-label text-cb-text-soft">
              PEAK {current ? current.peak : "—"} · 90 DAYS {series ? signed(series.delta) : "—"}
            </span>
          </p>
        </div>
        <Segmented
          aria-label="Rating pool"
          value={pool}
          onValueChange={(v) => props.onPool(v as Pool)}
          items={pools.map((p) => ({ value: p, label: POOL_LABEL[p] }))}
          data-testid="profile-pool"
        />
      </div>
      <div className={cn("relative transition-opacity", props.dim && "opacity-60")} aria-busy={props.dim}>
        {empty ? (
          <div className="flex h-[150px] items-center justify-center border border-dashed border-cb-border text-ui text-cb-text-soft" data-testid="profile-chart-ghost">
            {COPY.ratingGhost}
          </div>
        ) : (
          <>
            <svg viewBox={`0 0 ${CHART_W} ${CHART_H}`} className="h-[150px] w-full" role="img" aria-label={series!.aria} data-testid="profile-chart" preserveAspectRatio="none">
              <path d={pts!.d} fill="none" stroke="currentColor" strokeWidth={2} vectorEffect="non-scaling-stroke" className="text-cb-text" />
              {pts!.peak ? <circle cx={pts!.peak.x} cy={pts!.peak.y} r={4} className="fill-cb-accent" /> : null}
            </svg>
            <table className="sr-only">
              <caption>{series!.aria}</caption>
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Rating</th>
                </tr>
              </thead>
              <tbody>
                {distinctInstants(series!.points).map(([t, r]) => (
                  <tr key={t}>
                    <td>{new Date(t * 1000).toISOString().slice(0, 10)}</td>
                    <td>{r}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>
    </Card>
  );
}

// ── Recent games ─────────────────────────────────────────────────────────────────────────────────────────────────
function RecentGames({ rows, mode, total, onAll, newUser }: { rows: GameRowDTO[]; mode: ProfileMode; total: number; onAll: () => void; newUser: boolean }) {
  if (newUser || rows.length === 0) {
    return (
      <EmptyState
        size="card"
        title={COPY.noGamesTitle}
        body={COPY.noGamesBody}
        primary={
          mode === "own" ? (
            <Button asChild>
              <Link href="/play">{COPY.playGame}</Link>
            </Button>
          ) : undefined
        }
        secondary={mode === "own" ? <Link href="/settings/connected">{COPY.importChesscom}</Link> : undefined}
        data-testid="profile-recent-empty"
      />
    );
  }
  return (
    <Card className="flex flex-col gap-2" data-testid="profile-recent">
      <div className="flex items-center justify-between">
        <h2 className="font-serif text-xl text-cb-text">{COPY.recentGames}</h2>
        <button type="button" className="tap-target text-ui text-cb-text underline underline-offset-4" onClick={onAll}>
          {COPY.allGames(total)}
        </button>
      </div>
      <ul className="flex flex-col">
        {rows.map((row) => (
          <li key={row.ref}>
            <CompactRow row={row} mode={mode} />
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function CompactRow({ row, mode }: { row: GameRowDTO; mode: ProfileMode }) {
  const tone = row.result === "win" ? "text-cb-good" : row.result === "loss" ? "text-cb-bad" : "text-cb-text-soft";
  return (
    <Link
      href={gameHref(row, mode)}
      onClick={() => {
        if (mode !== "guest") trackProfile("profile_game_opened", { source: row.source, reviewStatus: row.analysisStatus, target: mode === "own" ? "review" : "replay" });
      }}
      className="grid min-h-11 grid-cols-[3.5rem_minmax(0,1fr)_auto] items-center gap-3 border-b border-cb-border py-2 text-body text-cb-text last:border-b-0 hover:bg-cb-fill"
      data-testid="profile-game-row"
      data-ref={row.ref}
      data-status={row.analysisStatus}
    >
      <span className={cn("text-label font-medium", tone)}>{RESULT_WORD[row.result]}</span>
      <span className="min-w-0">
        <span className="block truncate">
          {row.opponent.name}
          {row.opponent.rating !== null ? <span className="ml-2 text-cb-text-soft">{row.opponent.rating}</span> : null}
        </span>
        <span className="block truncate text-ui text-cb-text-soft">{row.headline ?? row.positionTitle ?? row.opening?.name ?? row.tc.label}</span>
      </span>
      <span className="text-right text-ui text-cb-text-soft">
        <span className="block">{row.ratingDelta !== null ? signed(row.ratingDelta) : ""}</span>
        <span className="block">{row.playedAtLabel}</span>
      </span>
    </Link>
  );
}

// ── Strengths / h2h / guest ─────────────────────────────────────────────────────────────────────────────────────
function StrengthsCard({ body }: { body: PlayerPublic }) {
  const o = body.overview!;
  if (!o.strengths) {
    return (
      <Card className="flex flex-col gap-3" data-testid="profile-strengths-empty">
        <h2 className="font-serif text-xl text-cb-text">{COPY.strengths}</h2>
        <p className="text-body text-cb-text-soft">{COPY.strengthsEmpty(Math.min(o.strengthsProgress.analysed, 20))}</p>
        {body.states.newUser ? (
          <div>
            <Button asChild variant="secondary">
              <Link href="/play">{COPY.playFirst}</Link>
            </Button>
          </div>
        ) : null}
      </Card>
    );
  }
  return (
    <Card className="flex flex-col gap-2" data-testid="profile-strengths">
      <h2 className="font-serif text-xl text-cb-text">{COPY.strengths}</h2>
      <p className="text-body text-cb-text">
        <span className="text-cb-text-soft">{COPY.costsMost}</span> {o.strengths.costsMost}.
      </p>
      <p className="text-body text-cb-text">
        <span className="text-cb-text-soft">{COPY.underTwo}</span> {o.strengths.clock}
      </p>
      <p className="text-body text-cb-text">
        <span className="text-cb-text-soft">{COPY.strength}</span> {o.strengths.strength}
      </p>
      <Link href={o.strengths.href} className="tap-target text-ui text-cb-text underline underline-offset-4">
        {COPY.seeWeakness}
      </Link>
    </Card>
  );
}

function H2HCard({ name, h2h }: { name: string; h2h: NonNullable<PlayerViewer["h2h"]> }) {
  const none = h2h.w + h2h.d + h2h.l === 0;
  return (
    <Card className="flex flex-col gap-2" data-testid="profile-h2h">
      <h2 className="font-serif text-xl text-cb-text">{COPY.h2hTitle(name)}</h2>
      {none ? (
        <p className="text-body text-cb-text-soft">{COPY.h2hNone}</p>
      ) : (
        <>
          <p className="text-body text-cb-text" data-testid="profile-h2h-line">
            {h2hLine(h2h)}
          </p>
          {h2h.last ? <p className="text-ui text-cb-text-soft">{h2h.last.summary}</p> : null}
          {h2h.last ? (
            <div>
              <Button asChild variant="secondary">
                <Link href={h2h.last.href} onClick={() => trackProfile("h2h_review_clicked", {})}>
                  {COPY.reviewTogether}
                </Link>
              </Button>
            </div>
          ) : null}
        </>
      )}
    </Card>
  );
}

function GuestPlayCard({ username }: { username: string }) {
  const back = encodeURIComponent(`/@${username}`);
  return (
    <Card className="flex flex-col gap-3" data-testid="profile-guest-cta">
      <h2 className="font-serif text-xl text-cb-text">{COPY.guestPlayTitle(username)}</h2>
      <p className="text-body text-cb-text-soft">{COPY.guestPlayBody(username)}</p>
      <div className="flex flex-wrap gap-2">
        <Button asChild>
          <Link href={`/sign-up?redirect_url=${back}`} onClick={() => trackProfile("guest_profile_cta_clicked", { cta: "trial" })} data-testid="profile-guest-trial">
            {COPY.startTrial}
          </Link>
        </Button>
        <Button asChild variant="text">
          <Link href={`/sign-in?redirect_url=${back}`} onClick={() => trackProfile("guest_profile_cta_clicked", { cta: "signin" })}>
            {COPY.haveAccount}
          </Link>
        </Button>
      </div>
    </Card>
  );
}

// ── Milestones strip ─────────────────────────────────────────────────────────────────────────────────────────────
export function MilestoneCard({ item, next }: { item: MilestoneItem; next?: boolean }) {
  return (
    <div className="flex items-center gap-3" data-testid={next ? "profile-milestone-next" : "profile-milestone"} data-kind={item.kind}>
      {/* A next goal fades its picture (the board's 45 %), never its text: faded text fails WCAG contrast. */}
      <span className={cn("shrink-0", next && "opacity-45")}>
        {item.fen ? <MiniBoard fen={item.fen} size={56} /> : <span className="block size-14 border border-cb-border" aria-hidden />}
      </span>
      <div className="min-w-0">
        {item.achievedAt ? (
          <p className="text-label text-cb-text-soft uppercase">
            {new Date(item.achievedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}
          </p>
        ) : (
          <p className="text-label text-cb-text-soft uppercase">
            {COPY.next} · {item.progress} / {item.target}
          </p>
        )}
        <p className="truncate text-body text-cb-text">{item.title}</p>
        {item.detail ? <p className="truncate text-ui text-cb-text-soft">{item.detail}</p> : null}
      </div>
    </div>
  );
}

function MilestonesStrip({ items, onAll }: { items: MilestoneItem[]; onAll: () => void }) {
  return (
    <Card className="pf-desktop-only flex flex-col gap-3" data-testid="profile-milestones-strip">
      <div className="flex items-center justify-between">
        <h2 className="font-serif text-xl text-cb-text">{COPY.milestones}</h2>
        <button type="button" className="tap-target text-ui text-cb-text underline underline-offset-4" onClick={onAll}>
          {COPY.seeAll}
        </button>
      </div>
      {items.length === 0 ? <p className="text-body text-cb-text-soft">{COPY.milestonesEmpty}</p> : items.map((m) => <MilestoneCard key={`${m.kind}:${m.key}`} item={m} />)}
    </Card>
  );
}
