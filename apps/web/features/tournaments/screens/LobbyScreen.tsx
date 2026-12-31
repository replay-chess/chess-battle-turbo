"use client";
// `/t/[slug]` while upcoming or lobby (phase-12 plan §4.3, §5.4; board V4TournamentLobby `joined | not_joined | host |
// started`, plus the upcoming, delayed and cancelled variants). Left: the countdown (+ Join / Start Now / Go to the
// Arena), the progress from the lobby's opening to the start, the host banner, the round-1 position, the facts and the
// invite link. Right: the players (seed order, the viewer pinned, JUST JOINED) with the footer "You're in · seed 9 of
// 18" + [Leave]. The room hook keeps the list, the counts and the snapshot current; `tournament:started` (or the
// countdown at 0, then one invalidate after 5 s) flips the page to the live arena in place (TournamentRoomScreen).
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Crown, Play } from "lucide-react";
import type { MyTournamentState, TournamentSnapshot } from "@repo/contracts/http/tournaments";
import { tournamentJoinPath } from "@repo/contracts/http/tournaments.plain";
import { Banner } from "@/components/ui/banner";
import { Button, buttonVariants } from "@/components/ui/button";
import { notify } from "@/components/ui/toast";
import { qk } from "@/lib/api/keys";
import { useTournamentUserEvents } from "@/lib/realtime/handlers/tournaments";
import { clockTime, formatLine, startLabel, TOURNAMENT_BUTTONS as B, TOURNAMENT_COPY as C, TOURNAMENT_HEADINGS as H } from "../copy";
import { useAutojoinArming } from "../autojoin";
import { displayPhase, lobbyViewState, withAutojoin, type LobbyViewState } from "../derive";
import { LOBBY_SHORTCUTS, useScreenKeys, useShortcutSection } from "../keys";
import {
  myTournamentStateQuery,
  participantsQuery,
  startFailureReason,
  tournamentDetailQuery,
  useJoinTournament,
  useLeaveTournament,
  useStartTournament,
  type ParticipantsPage,
} from "../queries";
import { useNow } from "../useNow";
import { useLabelTimeZone } from "../useTimeZone";
import { useArenaLive, useTournamentRoom } from "../useTournamentRoom";
import { CountdownTimer } from "../components/CountdownTimer";
import { copyInviteLink, InviteLinkField } from "../components/InviteLinkField";
import { trackTournament, useTournamentView } from "../telemetry";
import { LobbyPlayerList } from "../components/LobbyPlayerList";
import { PositionCard } from "../components/PositionCard";
import { gatedCta } from "../components/TournamentAside";
import { TournamentPill } from "../components/TournamentPill";
import type { TournamentViewer } from "./types";
import "../tournaments.css";

/** No `tournament:started` this long after the countdown reached 0 → one snapshot invalidate (§5.4 "Lobby → live"). */
export const STARTED_FALLBACK_MS = 5_000;

export type LobbyScreenProps = {
  snapshot: TournamentSnapshot;
  me: MyTournamentState | null;
  /** Page 1 of TOU-3 (`q = ""`) from the RSC. */
  participants: ParticipantsPage;
  viewer: TournamentViewer;
  demo?: { state: LobbyViewState; frozenNow: number; justJoined?: Record<string, number>; delayedTo?: number | null };
};

export function LobbyScreen({ snapshot: initial, me: initialMe, participants, viewer, demo }: LobbyScreenProps) {
  const router = useRouter();
  useAutojoinArming();
  const qc = useQueryClient();
  const slug = initial.tournament.slug;
  const signedIn = viewer.kind !== "signed_out";
  const watched = signedIn && !demo;
  const detailQ = useQuery({ ...tournamentDetailQuery(slug, watched), initialData: initial, enabled: !demo });
  const meQ = useQuery({ ...myTournamentStateQuery(slug, { watched, enabled: signedIn && !demo }), initialData: initialMe ?? undefined });
  const listQ = useInfiniteQuery({ ...participantsQuery(slug, "", watched), initialData: { pages: [participants], pageParams: [undefined] }, enabled: !demo });
  const live = useArenaLive(slug);
  const snapshot = demo ? initial : detailQ.data;
  const t = snapshot.tournament;
  const me = demo ? initialMe : (meQ.data ?? initialMe);
  const now = useNow({ serverNow: snapshot.serverNow, frozenNow: demo?.frozenNow });
  const labelZone = useLabelTimeZone(viewer.timeZone); // fix-r16 item 4: no #418 from the zone
  const phase = displayPhase(t, now);
  const startsAt = Date.parse(t.startsAt);
  const opensAt = Date.parse(t.lobbyOpensAt);
  const started = phase === "live" || phase === "finishing";
  const view: LobbyViewState = demo ? demo.state : lobbyViewState(me, started);
  const joined = view === "started" ? !!me?.participant : view === "joined" || (view === "host" && !!me?.participant);
  const [copiedAt, setCopiedAt] = useState<number | null>(null);
  const [lastJoin, setLastJoin] = useState("");
  useTournamentView(demo || (signedIn && !me) ? null : slug, "tournament_lobby_viewed", {
    joined,
    host: view === "host",
    seconds_to_start: Math.max(-86_400, Math.min(60 * 86_400, Math.round((startsAt - now) / 1000))),
  });

  useTournamentRoom(slug, {
    mode: "arena",
    myRef: viewer.ref,
    enabled: watched,
    onCancelled: (e) => {
      notify.warning(e.reason === "not_enough_players" ? C.cancelledToast : C.cancelledAdminToast, { id: `tn-toast-cancelled-${slug}` });
      router.replace(`/tournaments?cancelled=${encodeURIComponent(slug)}`);
    },
  });
  useTournamentUserEvents({ enabled: watched, pathname: `/t/${slug}` });

  // The countdown at 0 and no `started` within 5 s: one snapshot invalidate.
  const zero = startsAt - now <= 0;
  useEffect(() => {
    if (demo || !zero || started) return;
    const id = setTimeout(() => void qc.invalidateQueries({ queryKey: qk.tournaments.detail(slug), exact: true }), STARTED_FALLBACK_MS);
    return () => clearTimeout(id);
  }, [zero, started, slug, qc, demo]);

  // The polite line announces joins only (never the initial render).
  const justJoined = demo?.justJoined ?? live.justJoined;
  const joinedRefs = Object.keys(justJoined).join(",");
  useEffect(() => {
    if (!joinedRefs) return;
    const newest = Object.entries(justJoined).sort((a, b) => b[1] - a[1])[0];
    const row = listQ.data?.pages.flatMap((p) => p.rows).find((r) => r.player.ref === newest?.[0]);
    if (row) setLastJoin(C.joinedLive(row.player.displayName));
    // joinedRefs is the trigger; the list read is the current one.
  }, [joinedRefs, justJoined, listQ.data]);

  const join = useJoinTournament(slug);
  const leave = useLeaveTournament(slug);
  const start = useStartTournament(slug);
  const doJoin = () => {
    if (demo) return;
    trackTournament("tournament_join_clicked", { from: "lobby" });
    join.mutate(null, {
      onSuccess: () => notify.success(C.joinedToast(t.name), { id: `tn-toast-joined-${slug}` }),
      onError: () => notify.error(C.joinFailedToast, { id: `tn-toast-join-${slug}` }),
    });
  };
  const doLeave = () => {
    if (demo) return;
    leave.mutate(undefined, {
      onSuccess: () => {
        trackTournament("tournament_left", { from: "lobby" });
        notify.info(C.leftToast, { id: `tn-toast-left-${slug}` });
      },
      onError: (err) => (startFailureReason(err) === "already_started" ? notify.info(C.alreadyStartedToast) : undefined),
    });
  };
  const doStart = () => {
    if (demo) return;
    notify.info(C.startingToast, { id: `tn-toast-starting-${slug}` });
    start.mutate(undefined, {
      onError: (err) => {
        const r = startFailureReason(err);
        if (r === "not_host") notify.error(C.notHostToast);
        else if (r === "not_enough_players") notify.error(C.notEnoughToast);
      },
    });
  };
  const gated = !joined && view !== "started" ? gatedCta(viewer.kind, slug) : null;
  const inviteUrl = me?.inviteUrl ?? null;

  useShortcutSection("tournament-lobby", LOBBY_SHORTCUTS, !demo);
  useScreenKeys(
    {
      c: () => {
        if (!inviteUrl) return;
        void copyInviteLink(inviteUrl).then((ok) => {
          if (!ok) return;
          setCopiedAt(Date.now());
          trackTournament("tournament_invite_copied", { from: "lobby" });
        });
      },
      j: () => (view === "not_joined" && !gated ? doJoin() : undefined),
      s: () => (view === "host" ? doStart() : undefined),
    },
    !demo,
  );

  const position = t.positions[0] ?? t.source;
  const rows = listQ.data?.pages.flatMap((p) => p.rows) ?? participants.rows;
  const progress = started ? 100 : Math.max(0, Math.min(100, ((now - opensAt) / Math.max(1, startsAt - opensAt)) * 100));
  const delayedTo = demo?.delayedTo ?? live.delayedTo;
  const upcoming = phase === "upcoming";

  return (
    <div className="tn-page" data-rc-lock="" data-testid="lobby-screen" data-state={view} data-phase={phase}>
      <div className="tn-wrap">
        <header className="tn-head">
          <div className="tn-head__tt">
            <span className="tn-lbl">{H.lobby}</span>
            <h1 className="tn-h1 tn-clamp">{t.name}</h1>
          </div>
          <Link className={`${buttonVariants({ variant: "text" })} tn-desk`} href="/tournaments">
            <ArrowLeft aria-hidden="true" />
            {B.allTournaments}
          </Link>
        </header>
        <div className="tn-grid">
          <section className="tn-card tn-lobby" aria-labelledby="tn-cd-l" data-testid="lobby-countdown">
            <div className="tn-cd">
              <div style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 0 }}>
                <span id="tn-cd-l" className="tn-lbl tn-row-gap">
                  {view === "started" ? C.startedLobby : upcoming ? C.startsOn(startLabel(t.startsAt, now, labelZone)) : H.startsIn}
                  {upcoming ? <TournamentPill phase="upcoming" /> : null}
                </span>
                <CountdownTimer
                  target={view === "started" ? now : startsAt}
                  serverNow={snapshot.serverNow}
                  frozenNow={demo?.frozenNow}
                  format={upcoming ? "starts" : "clock"}
                  className="tn-big"
                  // Once started (early by the host, or on time) the line says when it started, never the old start time
                  // (verify-2 UI finding 8).
                  srLabel={
                    view === "started"
                      ? `Started at ${clockTime(t.startedAt ?? Math.min(now, startsAt), labelZone)} your time`
                      : `Starts at ${clockTime(t.startsAt, labelZone)} your time`
                  }
                  data-testid="lobby-timer"
                />
              </div>
              <div className="tn-actions" style={{ gap: 8 }}>
                {view === "not_joined" ? (
                  gated ? (
                    <Link className={buttonVariants({ variant: "primary" })} href={gated.href} prefetch={false} data-testid="lobby-join">
                      {gated.label}
                    </Link>
                  ) : (
                    <Button loading={join.isPending} onClick={doJoin} aria-keyshortcuts="J" data-testid="lobby-join">
                      {B.joinTournament}
                    </Button>
                  )
                ) : null}
                {view === "host" ? (
                  <Button iconStart={<Play aria-hidden="true" />} loading={start.isPending} onClick={doStart} aria-keyshortcuts="S" data-testid="lobby-start">
                    {B.startNow}
                  </Button>
                ) : null}
                {view === "started" ? (
                  <Link className={buttonVariants({ variant: "primary" })} href={`/t/${slug}`} data-testid="lobby-go-arena">
                    {B.goToArena}
                    <ArrowRight aria-hidden="true" />
                  </Link>
                ) : null}
              </div>
            </div>
            <div className="tn-bar" aria-hidden="true" data-emphasis={upcoming ? "low" : undefined} style={upcoming ? { opacity: 0.4 } : undefined}>
              <span style={{ width: `${progress}%` }} />
            </div>
            {gated?.note ? <p className="tn-p tn-soft tn-small">{gated.note}</p> : null}
            {view === "host" ? (
              <Banner tone="info" icon={<Crown />} data-testid="lobby-host">
                {C.hosting}
              </Banner>
            ) : null}
            {delayedTo ? (
              <Banner tone="warn" data-testid="lobby-delayed">
                {C.delayed(clockTime(delayedTo, labelZone))}
              </Banner>
            ) : null}
            <PositionCard position={position} eyebrow={H.round1} study={C.studyLine} />
            <div className="tn-kpis tn-short-hide">
              <div className="tn-kpi">
                <span className="tn-lbl">{H.format}</span>
                <span>{formatLine(t.durationMinutes)}</span>
              </div>
              <div className="tn-kpi">
                <span className="tn-lbl">{H.clock}</span>
                <span>{t.clock.label}</span>
              </div>
              <div className="tn-kpi">
                <span className="tn-lbl">{H.scoring}</span>
                <span>{C.scoringLine(t.scoring.win, t.scoring.draw)}</span>
              </div>
            </div>
            {inviteUrl ? <InviteLinkField url={inviteUrl} copiedAt={copiedAt} onCopy={() => trackTournament("tournament_invite_copied", { from: "lobby" })} /> : null}
            {!signedIn ? (
              <p className="tn-p tn-soft tn-small">
                <Link className="inline-flex min-h-11 items-center underline underline-offset-3" href={`/sign-in?redirect_url=${encodeURIComponent(withAutojoin(tournamentJoinPath(slug)))}`}>
                  {C.signInToFollow}
                </Link>
              </p>
            ) : null}
          </section>
          <LobbyPlayerList
            rows={rows}
            players={t.players}
            cap={t.cap}
            meRef={joined ? viewer.ref : null}
            hostRef={t.host?.ref ?? null}
            justJoined={justJoined}
            now={now}
            joined={joined}
            seed={me?.seed ?? null}
            canLeave={view !== "started" && (me?.canLeave ?? false)}
            leaving={leave.isPending}
            onLeave={doLeave}
            onEndReached={listQ.hasNextPage && !listQ.isFetchingNextPage ? () => void listQ.fetchNextPage() : undefined}
            announcement={lastJoin}
            live={watched}
          />
        </div>
      </div>
    </div>
  );
}
