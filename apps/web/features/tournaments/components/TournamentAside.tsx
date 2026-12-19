"use client";
// "Selected tournament" (phase-12 plan §4.1 "Aside CTA by phase", states `free`, trial, signed-out, no selection): the
// position board, pill, name, clock and time, the description, the avatar stack with "18 of 32 players" (phones: the
// places bar `role=img`), the rules (hidden when short, dropped on phones), the CTA by phase and the secondary link.
// Not a member: the paywall copy and [Renew to Join · $4.99 a Month] (or the trial / sign-in variant) with
// `returnTo = <join url>&autojoin=1`; watching and results stay open. The CTA warms the snapshot on pointer-enter.
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import type { TournamentCard } from "@repo/contracts/http/tournaments";
import type { TournamentPhase } from "@repo/domain/tournaments/phase";
import { tournamentJoinPath } from "@repo/contracts/http/tournaments.plain";
import { Avatar } from "@/components/ui/avatar";
import { buttonVariants } from "@/components/ui/button";
import { renewHref } from "@/lib/play/renew";
import { placesLine, placesTakenLabel, TOURNAMENT_BUTTONS as B, TOURNAMENT_COPY as C, TOURNAMENT_HEADINGS as H } from "../copy";
import { asideCta, asideSecondary, withAutojoin, type ViewerKind } from "../derive";
import { trackTournament } from "../telemetry";
import { PositionBoard } from "./PositionCard";
import { TournamentPill } from "./TournamentPill";

export type TournamentAsideProps = {
  card: TournamentCard | null;
  phase: TournamentPhase | null;
  registered: boolean;
  viewer: ViewerKind;
  when: string;
  topGameRef: string | null;
  /** Warm the snapshot and the route on pointer-enter (§5.10). */
  onWarm?: (slug: string) => void;
};

/** The gated CTA for a viewer who may not join yet (§4.1 `free`, the trial and signed-out variants). */
export function gatedCta(viewer: ViewerKind, slug: string): { label: string; href: string; note: string | null } | null {
  const ret = withAutojoin(tournamentJoinPath(slug));
  switch (viewer) {
    case "lapsed":
      return { label: B.renewToJoin, href: renewHref("trial_used", ret), note: C.freeGate };
    case "trial_eligible":
      return { label: B.trialAndJoin, href: renewHref("trial_available", ret), note: null };
    case "signed_out":
      return { label: B.signInToJoin, href: `/sign-in?redirect_url=${encodeURIComponent(ret)}`, note: null };
    case "member":
      return null;
  }
}

/** The aside CTA as the `tournament_cta_clicked` value (§10.1); "none" (All Tournaments) sends nothing. */
export const CTA_EVENT = { enter: "enter_arena", lobby: "open_lobby", join: "join", results: "see_results", none: null } as const;

export function TournamentAside({ card, phase, registered, viewer, when, topGameRef, onWarm }: TournamentAsideProps) {
  if (!card || !phase) {
    return (
      <aside className="tn-card tn-aside" aria-label={H.selected} data-testid="tournament-aside" data-state="none">
        <div className="tn-ghostboard" aria-hidden="true" />
        <span className="tn-soft">{H.pickTournament}</span>
      </aside>
    );
  }
  const cta = asideCta(card, phase, registered);
  const second = asideSecondary(card, phase, topGameRef);
  // Joining needs membership; entering, watching and results stay open (D12-9).
  const gated = cta.kind === "join" || ((cta.kind === "lobby" || cta.kind === "enter") && !registered) ? gatedCta(viewer, card.slug) : null;
  const fill = card.cap ? `${Math.min(100, Math.round((card.players / card.cap) * 100))}%` : "0%";
  return (
    <aside className="tn-card tn-aside" aria-label={H.selected} data-testid="tournament-aside" data-slug={card.slug} data-cta={gated ? "gated" : cta.kind}>
      <div className="tn-aside__top">
        <PositionBoard position={card.source} size={120} className="tn-aside__board" />
        <div style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
          <TournamentPill phase={phase} className="self-start" />
          <h2 className="tn-h2" style={{ fontSize: "1.625rem" }} aria-live="polite">
            {card.name}
          </h2>
          <span className="tn-soft tn-small">
            {card.clock.label} · {when}
          </span>
        </div>
      </div>
      <p className="tn-p tn-short-hide">{card.description}</p>
      <div className="tn-row-gap tn-desk">
        <span className="tn-stack" aria-hidden="true">
          {card.topAvatars.map((p) => (
            <Avatar key={p.ref ?? p.displayName} name={p.displayName} src={p.avatarUrl} size={28} seed={p.ref ?? p.displayName} />
          ))}
        </span>
        <span className="tn-soft tn-small">{placesLine(card.players, card.cap).split(" · ")[0]}</span>
      </div>
      <div className="tn-phone" style={{ flexDirection: "column", gap: 6 }}>
        <span className="tn-row-gap" style={{ justifyContent: "space-between" }}>
          <span className="tn-lbl">{H.players}</span>
          <span className="tn-mono" style={{ fontSize: 12 }}>
            {card.cap ? `${card.players} / ${card.cap}` : card.players}
          </span>
        </span>
        <span className="tn-placesbar" role="img" aria-label={placesTakenLabel(card.players, card.cap)}>
          <span style={{ width: fill }} />
        </span>
      </div>
      <ul className="tn-rules tn-tall tn-desk">
        {C.rules.map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ul>
      {gated ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }} data-testid="aside-gate">
          {gated.note ? <span className="tn-soft tn-small">{gated.note}</span> : null}
          {/* A document navigation: the gate leads to /pricing or /sign-in, outside the app layout (see JoinCard). */}
          <a
            className={buttonVariants({ variant: "primary" })}
            href={gated.href}
            onClick={() => (phase ? trackTournament("tournament_cta_clicked", { cta: viewer === "signed_out" ? "join" : "renew", phase }) : undefined)}
            data-testid="aside-cta"
          >
            {gated.label}
          </a>
          {second ? (
            <Link className={`${buttonVariants({ variant: "text" })} self-start`} href={second.href} prefetch={false}>
              {second.label}
            </Link>
          ) : null}
        </div>
      ) : (
        <>
          <Link
            className={buttonVariants({ variant: "primary" })}
            href={cta.href}
            onPointerEnter={() => (cta.kind === "enter" || cta.kind === "lobby" ? onWarm?.(card.slug) : undefined)}
            onClick={() => {
              const name = CTA_EVENT[cta.kind];
              if (name && phase) trackTournament("tournament_cta_clicked", { cta: name, phase });
            }}
            aria-keyshortcuts="Enter"
            data-testid="aside-cta"
          >
            {cta.label}
            <ArrowRight aria-hidden="true" />
          </Link>
          {second ? (
            <Link className={`${buttonVariants({ variant: "text" })} self-start`} href={second.href} prefetch={false} data-testid="aside-secondary">
              {second.label}
            </Link>
          ) : null}
        </>
      )}
    </aside>
  );
}
