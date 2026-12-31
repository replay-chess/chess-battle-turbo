"use client";
// The invite card (phase-12 plan §4.2; board V4TournamentJoin `default | starting_soon | joining | joined | closed | full
// | paywalled | not_found | error | loading`, plus the late-entry, trial, signed-out and maintenance variants of §4.2 and
// §5.3). Desktop: board left, details right (grid `minmax(220px,300px) minmax(0,1fr)`); phones and iPad portrait: one
// column that fits 393 × 852 without scrolling. The countdown is `role=timer aria-live=off` with "Starts at 19:00 your
// time" visually hidden; a polite line announces "Starting soon" at 10 min and "Started" at 0.
import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight, CircleCheck, Clock, Lock, TriangleAlert, Trophy, Users } from "lucide-react";
import type { InviteData } from "@repo/contracts/http/tournaments";
import { Avatar } from "@/components/ui/avatar";
import { Banner } from "@/components/ui/banner";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatLine, placesLine, positionCaption, TOURNAMENT_BUTTONS as B, TOURNAMENT_COPY as C, TOURNAMENT_HEADINGS as H } from "../copy";
import type { JoinViewState } from "../derive";
import { CountdownTimer } from "./CountdownTimer";
import { PositionBoard } from "./PositionCard";

export type JoinCardProps = {
  state: JoinViewState;
  invite: InviteData | null;
  /** The server clock (useNow) for the countdown; `frozenNow` in demos. */
  serverNow?: number | null;
  frozenNow?: number;
  /** "19:00" in the viewer's zone, for the hidden absolute time. */
  startsAtLabel: string;
  /** Minutes since the start (closed). */
  minutesAgo: number;
  /** Links for the gated variants (`returnTo` = this URL with autojoin=1). */
  renewHref: string;
  trialHref: string;
  signInHref: string;
  /** fix-r16 item 1: the room's URL with this invite's code (`/t/<slug>?c=<code>`): an invite-only room is shown to a
   * holder of the code who has not joined (Watch); default `/t/<slug>`. */
  roomHref?: string;
  /** A 429: the button counts down (RateLimitedInline). */
  retryInMs?: number | null;
  /** The polite announcement ("Starting soon", "Started"). */
  announcement?: string;
  onJoin?: () => void;
  /** The Renew / Trial link was clicked (telemetry; the link navigates on its own). */
  onPaywall?: (variant: "renew" | "trial") => void;
  onCountdownZero?: () => void;
};

/** The board's status rows (`.banner warn|info|bad|good`) through the kit's Banner. */
function StatusRow({ tone, icon, children, action }: { tone: "warn" | "info" | "good" | "bad"; icon: React.ReactNode; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <Banner tone={tone} icon={icon} action={action} live={tone === "bad" ? "assertive" : "polite"} data-testid={`join-status-${tone}`}>
      {children}
    </Banner>
  );
}

/** True once the card has hydrated: a Join tap before that reaches no handler (the e2e specs wait for it). */
function useHydrated(): boolean {
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  return hydrated;
}

export function JoinCard(p: JoinCardProps) {
  const hydrated = useHydrated();
  // `not_found` first: an unknown code has no invite at all, and it must not fall into the skeleton below
  // (INTEGRATE-FULL, owner test row 10; regression: bad-invite-not-found).
  if (p.state === "not_found") {
    return (
      <section className="tn-card tn-nf" data-testid="join-card" data-state="not_found">
        <Trophy className="text-cb-text-soft" size={28} strokeWidth={1.5} aria-hidden="true" />
        <h2 className="tn-h2">{C.notFoundTitle}</h2>
        <p className="tn-p tn-soft">{C.notFoundBody(p.invite?.inviter?.displayName ?? null)}</p>
        <Link className={buttonVariants({ variant: "primary" })} href="/tournaments">
          {B.browseTournaments}
        </Link>
      </section>
    );
  }
  if (p.state === "loading" || !p.invite) {
    return (
      <section className="tn-card tn-join" aria-busy="true" data-testid="join-card" data-state="loading">
        <Skeleton className="aspect-square w-full" />
        <div className="flex flex-col gap-3.5">
          <Skeleton className="h-2.5 w-2/5" />
          <Skeleton className="h-9 w-3/4" />
          <Skeleton className="h-15" />
          <Skeleton className="h-11 w-50" />
        </div>
      </section>
    );
  }
  const t = p.invite.tournament;
  const s = p.state;
  const joinable = s === "default" || s === "starting_soon" || s === "joining" || s === "error" || s === "late_entry" || s === "paused";
  const joinLabel = s === "joining" ? B.joining : s === "error" ? B.tryAgain : s === "late_entry" ? B.joinArena : B.joinTournament;
  const players = s === "full" ? (t.cap ?? t.players) : t.players;
  return (
    <section className="tn-card tn-join" aria-labelledby="tn-join-h" data-testid="join-card" data-state={s}>
      <div className="tn-join__board">
        <PositionBoard position={t.source} size={300} className="w-full" />
        <span className="tn-mono tn-soft tn-short-hide" style={{ fontSize: "0.6875rem", letterSpacing: "0.1em" }}>
          {positionCaption(t.source.label, t.source.sideToMove)}
        </span>
      </div>
      <div className="tn-join__body">
        {p.invite.inviter ? <span className="tn-lbl">{C.invitedBy(p.invite.inviter.displayName)}</span> : null}
        <h2 id="tn-join-h" className="tn-h2" style={{ fontSize: "2.25rem" }}>
          {t.name}
        </h2>
        <div className="tn-kpis">
          <div className="tn-kpi" style={{ padding: "10px 12px" }}>
            <span className="tn-lbl">{H.startsIn}</span>
            <CountdownTimer
              target={s === "closed" || s === "late_entry" ? 0 : Date.parse(t.startsAt)}
              serverNow={p.serverNow}
              frozenNow={p.frozenNow}
              className="tn-num"
              srLabel={`Starts at ${p.startsAtLabel} your time`}
              onZero={p.onCountdownZero}
              data-testid="join-countdown"
            />
          </div>
          <div className="tn-kpi" style={{ padding: "10px 12px" }}>
            <span className="tn-lbl">{H.format}</span>
            <span style={{ fontWeight: 500 }}>{formatLine(t.durationMinutes)}</span>
          </div>
          <div className="tn-kpi" style={{ padding: "10px 12px" }}>
            <span className="tn-lbl">{H.clock}</span>
            <span style={{ fontWeight: 500 }}>{t.clock.label}</span>
          </div>
        </div>
        <div className="tn-row-gap">
          <span className="tn-stack" aria-hidden="true">
            {t.topAvatars.map((a) => (
              <Avatar key={a.ref ?? a.displayName} name={a.displayName} src={a.avatarUrl} size={28} seed={a.ref ?? a.displayName} />
            ))}
          </span>
          <span className="tn-soft tn-small">{placesLine(players, t.cap)}</span>
        </div>
        <p className="sr-only" aria-live="polite">
          {p.announcement ?? ""}
        </p>
        {s === "starting_soon" ? <StatusRow tone="warn" icon={<Clock size={16} />}>{C.startingSoon}</StatusRow> : null}
        {s === "closed" ? (
          <StatusRow
            tone="info"
            icon={<Lock size={16} />}
            action={
              <Link className={buttonVariants({ variant: "text", size: "sm" })} href={p.roomHref ?? `/t/${t.slug}`}>
                {B.watch}
              </Link>
            }
          >
            {p.minutesAgo >= 0 ? C.closed(p.minutesAgo) : C.closedLate}
          </StatusRow>
        ) : null}
        {s === "full" ? (
          <StatusRow
            tone="info"
            icon={<Users size={16} />}
            action={
              <Link className={buttonVariants({ variant: "text", size: "sm" })} href="/tournaments">
                {B.findAnother}
              </Link>
            }
          >
            {C.full(t.cap ?? players)}
          </StatusRow>
        ) : null}
        {s === "paywalled" ? <StatusRow tone="info" icon={<Lock size={16} />}>{C.paywalled}</StatusRow> : null}
        {s === "error" ? <StatusRow tone="bad" icon={<TriangleAlert size={16} />}>{C.joinError}</StatusRow> : null}
        {s === "joined" ? <StatusRow tone="good" icon={<CircleCheck size={16} />}>{C.joined}</StatusRow> : null}
        {s === "paused" ? (
          <p id="tn-join-paused" className="tn-p tn-soft tn-small">
            {C.joinPaused}
          </p>
        ) : null}
        <div className="tn-actions">
          {joinable ? (
            <Button
              className="tn-join__cta"
              loading={s === "joining"}
              loadingLabel={B.joining}
              disabled={s === "paused" || (p.retryInMs ?? 0) > 0}
              aria-describedby={s === "paused" ? "tn-join-paused" : undefined}
              onClick={p.onJoin}
              data-testid="join-button"
              data-hydrated={hydrated ? "" : undefined}
            >
              {p.retryInMs && p.retryInMs > 0 ? `${joinLabel} · ${Math.ceil(p.retryInMs / 1000)}s` : joinLabel}
            </Button>
          ) : null}
          {s === "paywalled" ? (
            // A document navigation, not <Link>: /pricing is in the marketing layout, whose own ClerkProvider never
            // reports `isLoaded` after a client-side move from the app layout (its CTA stayed a skeleton; INTEGRATE-FULL,
            // regression: renew-pricing-skeleton).
            <a className={buttonVariants({ variant: "primary" })} href={p.renewHref} onClick={() => p.onPaywall?.("renew")} data-testid="join-renew">
              {B.renewAndJoin}
            </a>
          ) : null}
          {s === "trial" ? (
            <a className={buttonVariants({ variant: "primary" })} href={p.trialHref} onClick={() => p.onPaywall?.("trial")} data-testid="join-trial">
              {B.trialAndJoin}
            </a>
          ) : null}
          {s === "signed_out" ? (
            <Link className={buttonVariants({ variant: "primary" })} href={p.signInHref} prefetch={false} data-testid="join-sign-in">
              {B.signInToJoin}
            </Link>
          ) : null}
          {s === "joined" ? (
            <Link className={buttonVariants({ variant: "primary" })} href={`/t/${t.slug}`} data-testid="join-lobby">
              {B.goToLobby}
              <ArrowRight aria-hidden="true" />
            </Link>
          ) : null}
          <Link className={buttonVariants({ variant: "text" })} href="/tournaments">
            {B.allTournaments}
          </Link>
        </div>
      </div>
    </section>
  );
}
