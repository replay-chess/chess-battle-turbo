"use client";
// `/t/[slug]` while live or finishing (phase-12 plan §4.4, §4.5, §5.4; board V4TournamentLive `idle | searching | matched
// | in_game | ending_soon | not_participant` and the iPhone, Android, iPad L and iPad P live boards). Desktop: the
// pairing card over the top board on the left, the standings on the right. Phones: Segmented Standings | Top Board
// (`?view=`), the selected panel, and the pairing card pinned at the bottom, so Find Match is always reachable. iPad
// portrait: the pairing card across the top, then the top board (420 px) beside the standings.
//
// The room hook keeps the snapshot, standings, top board and live count current; Find Match / Cancel are socket
// commands (the critical `arena_search` hold while searching); the match card counts 5 s on the server clock and opens
// the game only in this visible tab. No polling while the socket is down (D12-5): "Reconnecting to the arena", Find
// Match disabled, the standings as last seen; after 25 s a Reload button.
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MyTournamentState, TournamentSnapshot } from "@repo/contracts/http/tournaments";
import { tournamentResultsPath } from "@repo/contracts/http/tournaments.plain";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { notify } from "@/components/ui/toast";
import { paywallTarget } from "@/lib/api/errors";
import { qk } from "@/lib/api/keys";
import { getRealtime } from "@/lib/realtime/connection";
import { GO_TO_GAME, PAIRED_TOAST, pairedToastId, useTournamentUserEvents } from "@/lib/realtime/handlers/tournaments";
import { useConnection } from "@/lib/realtime/useConnection";
import { notifyMaintenanceRefusal, useSystemNotice } from "@/lib/system/useSystemNotice";
import { dispatchArena, matchedCountdownMs, shouldAutoNavigate, useArenaEntry, useArenaStore, type ArenaEntry } from "../arenaStore";
import { arenaMeLine, clockTime, liveEyebrow, spectatorLine, TOURNAMENT_BUTTONS as B, TOURNAMENT_COPY as C, TOURNAMENT_HEADINGS as H } from "../copy";
import { useAutojoinArming } from "../autojoin";
import { currentPosition, displayPhase, shortSlotLabel, type ArenaViewState } from "../derive";
import { ARENA_SHORTCUTS, useScreenKeys, useShortcutSection } from "../keys";
import { myTournamentStateQuery, standingsQuery, tournamentDetailQuery, useJoinTournament, withArenaCode } from "../queries";
import { loadedRows, type StandingsPage } from "../standings";
import { useNow } from "../useNow";
import { useLabelTimeZone } from "../useTimeZone";
import { cancelSearch, findMatch, useArenaLive, useTournamentRoom, type ArenaLive } from "../useTournamentRoom";
import { ArenaHeader, ENDING_SOON_MS } from "../components/ArenaHeader";
import { PairingCard, type PairingView } from "../components/PairingCard";
import { StandingsList } from "../components/StandingsList";
import { gatedCta } from "../components/TournamentAside";
import { spectateHref, TopBoardCard } from "../components/TopBoardCard";
import { trackTournament, useTournamentView, waitMs } from "../telemetry";
import type { TournamentViewer } from "./types";
import "../tournaments.css";

/** Socket down this long → the [Reload] text button (§4.5). */
export const RELOAD_AFTER_MS = 25_000;
/** `tournament:ended`: to the results after 2 s (at once when the viewer is not in a game, §4.4 "Arena lifecycle"). */
export const ENDED_NAV_MS = 2_000;
/** A `rate_limited` refusal without `retryAfterMs`: how long Find Match stays disabled. */
export const FIND_COOLDOWN_FALLBACK_MS = 3_000;

export type PhoneView = "standings" | "board";

export type LiveArenaScreenProps = {
  snapshot: TournamentSnapshot;
  me: MyTournamentState | null;
  /** Page 1 of TOU-6 from the RSC. */
  standings: StandingsPage;
  viewer: TournamentViewer;
  /** `?view=standings|board` (phones). */
  view?: PhoneView;
  demo?: {
    state: ArenaViewState;
    frozenNow: number;
    entry?: ArenaEntry;
    live?: Partial<ArenaLive>;
    offline?: boolean;
    maintenance?: boolean;
  };
};

export function LiveArenaScreen({ snapshot: initial, me: initialMe, standings, viewer, view: initialView = "standings", demo }: LiveArenaScreenProps) {
  const router = useRouter();
  useAutojoinArming();
  const qc = useQueryClient();
  const slug = initial.tournament.slug;
  const signedIn = viewer.kind !== "signed_out";
  const watched = signedIn && !demo;

  const detailQ = useQuery({ ...tournamentDetailQuery(slug, watched), initialData: initial, enabled: !demo });
  const meQ = useQuery({ ...myTournamentStateQuery(slug, { watched, enabled: signedIn && !demo }), initialData: initialMe ?? undefined });
  const standQ = useInfiniteQuery({ ...standingsQuery(slug, watched), initialData: { pages: [standings], pageParams: [undefined] }, enabled: !demo });
  const snapshot = demo ? initial : detailQ.data;
  const t = snapshot.tournament;
  const me = demo ? initialMe : (meQ.data ?? initialMe);
  const storeEntry = useArenaEntry(slug);
  const entry = demo?.entry ?? storeEntry;
  const storeLive = useArenaLive(slug);
  const live: ArenaLive = demo ? { topBoard: null, topBoardKnown: true, liveCount: null, justJoined: {}, delayedTo: null, ...demo.live } : storeLive;
  const conn = useConnection();
  const notice = useSystemNotice();
  const now = useNow({ serverNow: snapshot.serverNow, frozenNow: demo?.frozenNow });
  const labelZone = useLabelTimeZone(viewer.timeZone); // fix-r16 item 4: no #418 from the zone
  const [phoneView, setPhoneView] = useState<PhoneView>(initialView);
  const [ended, setEnded] = useState(false);
  const [offlineSince, setOfflineSince] = useState<number | null>(null);
  const [findRefusal, setFindRefusal] = useState<string | null>(null);
  // `rate_limited` → Find Match stays disabled until `retryAfterMs` has passed (plan §5.4; verify-1-cycle-2 plan 5).
  const [findCooldownUntil, setFindCooldownUntil] = useState<number | null>(null);
  const findCooldown = findCooldownUntil !== null && now < findCooldownUntil;

  const phase = displayPhase(t, now);
  const endsAt = t.endsAt ? Date.parse(t.endsAt) : null;
  const participant = !!me?.participant;
  const offline = demo ? !!demo.offline : signedIn && conn !== "live";
  const maintenance = demo ? !!demo.maintenance : !!notice && notice.mode === "active" && (notice.affects.includes("online") || notice.affects.includes("all"));

  useTournamentView(demo || (signedIn && !me) ? null : slug, "tournament_arena_viewed", { participant, phase });

  // The server says the viewer plays (TOU-7 `in_game`): the store follows (it survives navigation to the game and back).
  const meGame = me?.state === "in_game" ? me.currentGameRef : null;
  useEffect(() => {
    if (demo || !meGame) return;
    dispatchArena(slug, { type: "in_game", gameRef: meGame, source: "server" });
  }, [meGame, slug, demo]);

  useTournamentRoom(slug, {
    mode: "arena",
    myRef: viewer.ref,
    enabled: watched,
    onEnded: (_e, inGame) => {
      setEnded(true);
      setTimeout(() => router.replace(withArenaCode(slug, tournamentResultsPath(slug))), inGame ? ENDED_NAV_MS : 0);
    },
    onCancelled: (e) => {
      notify.warning(e.reason === "not_enough_players" ? C.cancelledToast : C.cancelledAdminToast, { id: `tn-toast-cancelled-${slug}` });
      router.replace(`/tournaments?cancelled=${encodeURIComponent(slug)}`);
    },
  });
  useTournamentUserEvents({
    enabled: watched,
    pathname: `/t/${slug}`,
    onPaired: (f, onArena) => {
      router.prefetch(`/game/${f.gameRef}`);
      if (!onArena || f.slug !== slug) {
        notify.info(PAIRED_TOAST, { id: pairedToastId(f.gameRef), action: { label: GO_TO_GAME, onClick: () => router.push(`/game/${f.gameRef}`) } });
      }
    },
  });

  // Matched: open the game when the 5 s are up, only in this visible tab (O12-2).
  const matchedRef = entry.state === "matched" ? entry.gameRef : null;
  const navAt = entry.autoNavAt;
  const nowRef = useRef(now);
  // The server-clock offset of the last render: "now" for a timer or a visibility event that fires between renders.
  const offsetRef = useRef(0);
  useEffect(() => {
    nowRef.current = now;
    offsetRef.current = now - Date.now();
  });
  const pairedSent = useRef<string | null>(null);
  const matchedSince = entry.state === "matched" ? entry.since : null;
  useEffect(() => {
    if (demo || !matchedRef || pairedSent.current === matchedRef) return;
    pairedSent.current = matchedRef;
    const mine = me?.row?.player.rating ?? null;
    const theirs = entry.opponent?.rating ?? null;
    trackTournament("arena_paired", {
      wait_ms: waitMs(matchedSince, nowRef.current),
      rating_gap: mine !== null && theirs !== null ? Math.min(4_000, Math.abs(mine - theirs)) : 0,
    });
  });
  // A search the server ended (§5.4 `search_ended`): the reason, once per banner.
  const banner = entry.banner ?? null;
  const bannerSent = useRef<string | null>(null);
  useEffect(() => {
    if (!banner) bannerSent.current = null;
    if (demo || !banner || bannerSent.current === banner) return;
    bannerSent.current = banner;
    trackTournament("arena_search_ended", { reason: banner });
  });
  useEffect(() => {
    if (demo || !matchedRef || navAt === null) return;
    router.prefetch(`/game/${matchedRef}`);
    // `shouldAutoNavigate` decides (arenaStore.test.ts): matched, the 5 s up, this tab visible, on this arena. A tab that
    // was hidden at the 5 s mark goes when it becomes visible again (verify-2 plan-completeness N2), not never.
    const go = (atLeast: number) => {
      const current = useArenaStore.getState().bySlug[slug];
      if (!current || current.gameRef !== matchedRef) return;
      const t = Math.max(Date.now() + offsetRef.current, atLeast);
      if (!shouldAutoNavigate(current, { now: t, visible: document.visibilityState !== "hidden", onArena: true })) return;
      dispatchArena(slug, { type: "in_game", gameRef: matchedRef });
      router.push(`/game/${matchedRef}`);
    };
    // The current server-clock time sets the delay once (re-arming every tick would never fire).
    const id = setTimeout(() => go(navAt), Math.max(0, navAt - nowRef.current));
    const onVisible = () => {
      if (document.visibilityState === "visible") go(0);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [matchedRef, navAt, slug, router, demo]);

  // Socket down: remember since when (the Reload button after 25 s).
  useEffect(() => {
    if (!offline) setOfflineSince(null);
    else setOfflineSince((s) => s ?? nowRef.current);
  }, [offline]);

  const goToGame = () => {
    if (!entry.gameRef) return;
    dispatchArena(slug, { type: "in_game", gameRef: entry.gameRef });
    router.push(`/game/${entry.gameRef}`);
  };
  const find = async () => {
    const rt = getRealtime();
    if (demo || !rt) return;
    if (findCooldownUntil !== null && Date.now() < findCooldownUntil) return;
    trackTournament("arena_find_match_clicked", { from_game_over: false });
    const out = await findMatch(rt, slug, () => now);
    if (out.ok) {
      setFindRefusal(null);
      return;
    }
    // Every refusal leaves a visible outcome and names itself on the screen (`data-find-refusal`), so neither a member
    // nor a spec meets a silent revert to idle (verify-2 plan-completeness N3, tests-quality 1).
    setFindRefusal(out.code);
    switch (out.code) {
      case "not_member":
        router.push(paywallTarget(out.reason, `/t/${slug}`));
        return;
      case "not_participant":
        void qc.invalidateQueries({ queryKey: qk.tournaments.me(slug), exact: true });
        return;
      case "phase":
        void qc.invalidateQueries({ queryKey: qk.tournaments.detail(slug), exact: true });
        return;
      case "already_in_game":
        if (out.gameRef) router.push(`/game/${out.gameRef}`);
        else notify.info(C.findInGame, { id: `tn-toast-find-${slug}` });
        return;
      case "maintenance":
        notifyMaintenanceRefusal("find_match", out.retryAfterMs ?? null);
        return;
      case "rate_limited":
        setFindCooldownUntil(Date.now() + Math.max(1_000, out.retryAfterMs ?? FIND_COOLDOWN_FALLBACK_MS));
        notify.info(C.findRateLimited, { id: `tn-toast-find-${slug}` });
        return;
      case "not_connected":
        notify.warning(C.findNotConnected, { id: `tn-toast-find-${slug}` });
        return;
      default:
        notify.warning(C.findFailed, { id: `tn-toast-find-${slug}` });
        return;
    }
  };
  const cancel = () => {
    const rt = getRealtime();
    if (demo || !rt) return;
    trackTournament("arena_search_cancelled", { wait_ms: waitMs(entry.since, now) });
    void cancelSearch(rt, slug);
  };
  const joinM = useJoinTournament(slug);
  const lateJoin = () => {
    if (demo) return;
    const until = t.lateJoinUntil ? Date.parse(t.lateJoinUntil) : now;
    trackTournament("tournament_late_join_clicked", { minutes_left: Math.max(0, Math.min(240, Math.floor((until - now) / 60_000))) });
    trackTournament("tournament_join_clicked", { from: "arena_late" });
    joinM.mutate(null, { onError: () => notify.error(C.joinFailedToast, { id: `tn-toast-join-${slug}` }) });
  };

  const board = live.topBoardKnown ? live.topBoard : snapshot.topBoardHint;
  const viewState: ArenaViewState = demo
    ? demo.state
    : !participant
      ? "not_participant"
      : entry.state === "searching" || entry.state === "matched" || entry.state === "in_game"
        ? entry.state
        : endsAt !== null && endsAt - now < ENDING_SOON_MS && phase === "live"
          ? "ending_soon"
          : "idle";
  const pairingView: PairingView = viewState === "ending_soon" ? "idle" : viewState;
  const shown: ArenaEntry = entry;

  useShortcutSection("tournament-arena", ARENA_SHORTCUTS, !demo);
  useScreenKeys(
    {
      f: () => (pairingView === "idle" && !offline && !maintenance && phase === "live" ? void find() : pairingView === "searching" ? cancel() : undefined),
      escape: () => (pairingView === "searching" ? cancel() : undefined),
      enter: () => (pairingView === "matched" ? goToGame() : undefined),
      "1": () => setPhoneView("standings"),
      "2": () => setPhoneView("board"),
      w: () => (board ? router.push(spectateHref(board.gameRef, signedIn)) : undefined),
    },
    !demo,
  );

  // `?view=` follows the segment (replaceState, no round trip).
  useEffect(() => {
    if (demo) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get("view") === phoneView) return;
    url.searchParams.set("view", phoneView);
    window.history.replaceState(window.history.state, "", `${url.pathname}?${url.searchParams.toString()}`);
  }, [phoneView, demo]);

  const myRow = me?.row ?? null;
  const rows = demo ? standings.rows : loadedRows(standQ.data);
  const total = standQ.data?.pages[0]?.total ?? standings.total;
  const liveCount = live.liveCount ?? t.liveGames;
  const slot = currentPosition(t, now);
  const gate = gatedCta(viewer.kind, slug);
  const myGameBoard = board && entry.gameRef && board.gameRef === entry.gameRef ? board : null;
  const mySide = myGameBoard && viewer.ref ? (myGameBoard.white.ref === viewer.ref ? "w" : myGameBoard.black.ref === viewer.ref ? "b" : null) : null;

  return (
    <div className="tn-page" data-rc-lock="" data-testid="arena-screen" data-state={viewState} data-phase={phase} data-socket={offline ? "offline" : "live"} data-find-refusal={findRefusal ?? undefined}>
      <div className="tn-wrap" data-fill="">
        <div style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}>
          <ArenaHeader eyebrow={liveEyebrow(t.clock.label, shortSlotLabel(slot.label))} title={t.name} endsAt={endsAt} serverNow={snapshot.serverNow} frozenNow={demo?.frozenNow} />
          {offline && signedIn ? (
            <p className="tn-p tn-small tn-row-gap" role="status" data-testid="arena-offline" style={{ color: "var(--cb-warn)" }}>
              <span className="tn-spin" aria-hidden="true" style={{ width: 12, height: 12 }} />
              {C.reconnecting}
              {offlineSince !== null && now - offlineSince >= RELOAD_AFTER_MS ? (
                <Button variant="text" size="sm" onClick={() => window.location.reload()}>
                  {B.reload}
                </Button>
              ) : null}
            </p>
          ) : null}
          {ended ? (
            <p className="tn-p tn-small" role="status" data-testid="arena-ended">
              {C.arenaFinished}
            </p>
          ) : null}
        </div>
        <div className="tn-grid" data-arena="">
          <div className="tn-arena-left">
            <PairingCard
              view={pairingView}
              meLine={participant && myRow ? arenaMeLine(myRow.rank, myRow.score, myRow.games) : participant ? arenaMeLine(null, 0, 0) : spectatorLine(t.players, liveCount)}
              streak={myRow?.streak ?? 0}
              fire={myRow?.fire ?? false}
              rating={myRow?.player.rating ?? null}
              searchingMs={shown.since !== null ? Math.max(0, now - shown.since) : 0}
              match={shown.state === "matched" && shown.opponent && shown.color && shown.gameRef ? { opponent: shown.opponent, color: shown.color, leftMs: matchedCountdownMs(shown, now), gameRef: shown.gameRef } : null}
              game={
                shown.state === "in_game" && shown.gameRef
                  ? {
                      gameRef: shown.gameRef,
                      opponentName: shown.opponent?.displayName ?? (myGameBoard && mySide ? (mySide === "w" ? myGameBoard.black.displayName : myGameBoard.white.displayName) : null),
                      move: myGameBoard?.moveNo ?? null,
                      clockMs: myGameBoard?.clocks && mySide ? (myGameBoard.clocks.run === mySide ? Math.max(0, myGameBoard.clocks[mySide] - (now - myGameBoard.clocks.at)) : myGameBoard.clocks[mySide]) : null,
                    }
                  : null
              }
              lateUntil={phase === "live" && t.lateJoinUntil && Date.parse(t.lateJoinUntil) > now ? clockTime(t.lateJoinUntil, labelZone) : null}
              endingSoon={viewState === "ending_soon" || (endsAt !== null && endsAt - now < ENDING_SOON_MS && phase === "live")}
              closed={phase === "finishing"}
              maintenance={maintenance}
              offline={offline}
              cooldown={findCooldown}
              banner={shown.banner}
              finalScore={myRow?.score ?? null}
              joinBusy={joinM.isPending}
              join={gate ? { href: gate.href, label: gate.label } : { onJoin: lateJoin, label: B.joinArena }}
              onFind={() => void find()}
              onCancel={cancel}
              onGo={goToGame}
              onDismissBanner={() => dispatchArena(slug, { type: "dismiss_banner" })}
            />
            <div className="tn-pane" data-pane="board" data-hidden={phoneView !== "board" ? "" : undefined}>
              <TopBoardCard board={board} known={live.topBoardKnown || !!snapshot.topBoardHint || !watched || liveCount === 0} clockLabel={t.clock.label} serverNow={snapshot.serverNow} frozenNow={demo?.frozenNow} signedIn={signedIn} />
            </div>
          </div>
          <div className="tn-seg">
            <Segmented
              value={phoneView}
              onValueChange={setPhoneView}
              items={[
                { value: "standings", label: B.standings },
                { value: "board", label: B.topBoard },
              ]}
              aria-label={H.view}
              fill
              size="touch"
              data-testid="arena-segments"
            />
          </div>
          <div className="tn-pane" data-pane="standings" data-hidden={phoneView !== "standings" ? "" : undefined}>
            <StandingsList
              rows={rows}
              total={total}
              meRef={viewer.ref}
              myRow={myRow}
              live={watched || !!demo}
              signInLine={!signedIn}
              onEndReached={standQ.hasNextPage && !standQ.isFetchingNextPage && !demo ? () => void standQ.fetchNextPage() : undefined}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
