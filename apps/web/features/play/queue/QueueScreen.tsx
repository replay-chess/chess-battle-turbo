"use client";
// `/play/online` (phase-09 plan §4.0, §4.2, §4.3; boards V3Queue, V3NoOpponent, V3MatchFound and their iPhone,
// Android and iPad variants): the board column (opponent bar, the queued position, the member's bar) and the aside
// (the queue card, then match found). The board and bars paint from the server render before the socket connects;
// `useQueue` drives the rest. One viewport (BoardStage lock mode); on phones and iPad portrait the shell's top bar
// reads "‹ Play · Blitz 5+3 · rated" and there is no tab bar (the card's actions sit at the bottom instead).
import { useEffect } from "react";
import { INITIAL_FEN } from "@repo/game-core/constants";
import type { PositionPreview } from "@repo/contracts/http/challenges";
import { StaticBoard } from "@/components/board/StaticBoard";
import { BoardStage } from "@/components/layout/BoardStage";
import { ShellBackOverride } from "@/components/shell/back-override";
import { TopBarTitle } from "@/components/shell/TopBarTitle";
import { useConnection } from "@/lib/realtime/useConnection";
import { MatchFoundCard } from "./MatchFoundCard";
import { QueueCard, type OfflineAction } from "./QueueCard";
import {
  announcement,
  boardLabel,
  colorWish,
  hubHref,
  isSearchState,
  presetClock,
  QUEUE_COPY,
  SIDE_WORD,
  tcLine,
  type MatchState,
  type QueueModel,
  type QueueParams,
} from "./queue-machine";
import { useQueue } from "./useQueue";
import "./queue.css";

export type QueueMe = {
  name: string;
  initials: string;
  avatarUrl: string | null;
  /** The pool rating ("1184", "1184?" while provisional). */
  rating: string;
  ratingValue: number;
};

export type QueueInitial = {
  params: QueueParams;
  /** The position of the day for `pos=legend` (null: the standard start, or no usable legend pool). */
  preview: PositionPreview | null;
  me: QueueMe;
};

/** /dev/ui/play/{queue,match}: a model built from the contract fixtures, a fixed clock, no socket. */
export type QueueDemo = { model: QueueModel; frozenNow: number; matchState?: MatchState };

export type QueueScreenProps = {
  initial: QueueInitial;
  demo?: QueueDemo;
  /** P11's offline bot link (coverage C-10); absent until P11 passes it. */
  offlineAction?: OfflineAction;
};

type BarProps = {
  initials: string;
  avatarUrl?: string | null;
  name: string;
  rating?: string;
  sub: string;
  live?: boolean;
  /** The opponent placeholder: the dark avatar ("?", or a spinner while searching). */
  placeholder?: boolean;
  spinning?: boolean;
  slide?: boolean;
  clock: string;
  testId: string;
};

function QueueBar({ initials, avatarUrl, name, rating, sub, live, placeholder, spinning, slide, clock, testId }: BarProps) {
  return (
    <div className="qu-bar" data-testid={testId} data-slide={slide ? "" : undefined}>
      <span className="qu-bar__av" aria-hidden="true" data-searching={placeholder ? "" : undefined}>
        {spinning ? (
          <span className="qu-bar__spin" />
        ) : avatarUrl ? (
          // A plain img: the avatar host (Clerk, Google) is not in next/image's list, and the bar is 32 px.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={avatarUrl} alt="" width={32} height={32} referrerPolicy="no-referrer" />
        ) : (
          initials
        )}
      </span>
      <span className="qu-bar__nm">
        <span className="qu-bar__name">
          {name}
          {rating ? <span className="qu-mono qu-soft" style={{ fontSize: "0.75rem" }}>{` ${rating}`}</span> : null}
        </span>
        <span className="qu-bar__sub">
          {live ? <span className="qu-dot" aria-hidden="true" /> : null}
          {sub}
        </span>
      </span>
      <span className="qu-bar__clk" aria-label={`Clock ${clock}`}>
        {clock}
      </span>
    </div>
  );
}

export function QueueScreen({ initial, demo, offlineAction }: QueueScreenProps) {
  const { params, me } = initial;
  const queue = useQueue({ params, enabled: !demo, rating: me.ratingValue, preview: initial.preview });
  const model = demo?.model ?? queue.model;
  const socket = useConnection();
  const frozenNow = demo?.frozenNow;

  const preview = model.join ? model.join.preview : params.pos === "legend" ? initial.preview : null;
  const match = model.state === "matched" ? model.match : null;
  const tc = match?.preset ?? params.tc;
  const clock = presetClock(tc);
  const searching = isSearchState(model.state);
  const orientation = match?.you ?? (params.color === "black" ? "b" : "w");
  const ownRating = model.join ? `${model.join.rating.value}${model.join.rating.provisional ? "?" : ""}` : me.rating;

  // Esc = Cancel Search (§4.2 Interactions), unless a dialog, menu or field has the key.
  const cancel = queue.cancel;
  const cancellable = !demo && (searching || model.state === "timeout" || model.state === "error" || model.state === "offline");
  useEffect(() => {
    if (!cancellable) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const t = e.target instanceof Element ? e.target : null;
      if (t?.closest('[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"],input,textarea,select')) return;
      cancel();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [cancellable, cancel]);

  const top = match ? (
    <QueueBar
      initials={match.opponent.initials}
      avatarUrl={match.opponent.avatarUrl}
      name={match.opponent.displayName}
      rating={`${match.opponent.rating}${match.opponent.provisional ? "?" : ""}`}
      sub={`${SIDE_WORD[match.you === "w" ? "b" : "w"]} · joined`}
      slide
      clock={clock}
      testId="queue-bar-opponent"
    />
  ) : (
    <QueueBar
      initials="?"
      name={QUEUE_COPY.opponent}
      sub={searching ? QUEUE_COPY.oppSearching : model.state === "timeout" ? QUEUE_COPY.oppNobody : "—"}
      live={searching}
      placeholder
      spinning={searching}
      clock={clock}
      testId="queue-bar-opponent"
    />
  );
  const bottom = (
    <QueueBar
      initials={me.initials}
      avatarUrl={me.avatarUrl}
      name={me.name}
      rating={ownRating}
      sub={match ? `${SIDE_WORD[match.you]} · you` : colorWish(params.color)}
      clock={clock}
      testId="queue-bar-you"
    />
  );

  const aside = match ? (
      <MatchFoundCard
        key={match.gameRef}
        match={match}
        queuedTc={params.tc}
        preview={preview}
        studySeconds={model.join?.studySeconds ?? (preview ? 30 : 0)}
        onGo={queue.goToBoard}
        demoState={demo?.matchState}
        frozenNow={frozenNow}
      />
    ) : (
      <QueueCard
        model={model}
        params={params}
        preview={preview}
        onCancel={queue.cancel}
        onRetry={queue.retry}
        onPlayBot={queue.playBot}
        offlineAction={offlineAction}
        frozenNow={frozenNow}
      />
    );

  return (
    <div
      className="qu-root"
      data-rc-queue=""
      data-testid="queue-screen"
      data-state={model.state}
      data-socket={socket}
      data-start={model.join ? (model.join.preview ? "legend" : "start") : undefined}
    >
      <ShellBackOverride target={{ key: "play", href: hubHref(params), label: "Play" }} />
      <TopBarTitle>
        <span className="qu-lbl" style={{ color: "var(--cb-text)" }} data-testid="queue-topbar-title">
          {tcLine(tc, match ? match.rated : true)}
        </span>
      </TopBarTitle>
      <p className="sr-only" role="status" aria-live="polite" data-testid="queue-status">
        {announcement(model, params.tc)}
      </p>
      <BoardStage
        label="Board"
        asideWidth="hub"
        top={top}
        bottom={bottom}
        board={
          <div className="qu-board" data-pulse={searching ? "" : undefined} data-fen={preview?.fen ?? INITIAL_FEN}>
            <StaticBoard fen={preview?.fen ?? INITIAL_FEN} label={boardLabel(preview, !match)} orientation={orientation} data-testid="queue-board" />
          </div>
        }
        aside={aside}
      />
    </div>
  );
}
