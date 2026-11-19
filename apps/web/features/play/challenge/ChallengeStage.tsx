// The board column of every challenge screen (phase-09 plan §4.0, §4.4, §4.5; boards V3ChallengeShare,
// V3ChallengeAccept): BoardStage with the two player bars, a static board (no hooks, no chess.js) and the aside. Server
// compatible. `data-rc-challenge` hides the phone tab bar (the page's actions sit in the aside's footer instead).
import { BoardStage } from "@/components/layout/BoardStage";
import { StaticBoard } from "@/components/board/StaticBoard";
import { cn } from "@/lib/utils";
import "./challenge.css";

export type BarProps = {
  /** "MK" or "?" */
  initials: string;
  avatarUrl?: string | null;
  name: string;
  /** "1212", "1184?" or "". */
  rating?: string;
  /** "Black · waiting for you" */
  sub: string;
  /** A pulsing dot before the sub line (someone is expected). */
  live?: boolean;
  clock: string;
  testId?: string;
};

export function ChallengeBar({ initials, avatarUrl, name, rating, sub, live, clock, testId }: BarProps) {
  return (
    <div className="ch-bar" data-testid={testId}>
      <span className="ch-bar__av" aria-hidden="true">
        {avatarUrl ? (
          // A plain img: the avatar host (Clerk, Google) is not in next/image's list, and the bar is 32 px.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={avatarUrl} alt="" width={32} height={32} referrerPolicy="no-referrer" />
        ) : (
          initials
        )}
      </span>
      <span className="ch-bar__nm">
        <span className="ch-bar__name">
          {name}
          {rating ? <span className="ch-mono ch-soft" style={{ fontSize: "0.75rem" }}> {rating}</span> : null}
        </span>
        <span className="ch-bar__sub">
          {live ? <span className="ch-dot" aria-hidden="true" /> : null}
          {sub}
        </span>
      </span>
      <span className="ch-bar__clk" aria-label={`Clock ${clock}`}>
        {clock}
      </span>
    </div>
  );
}

export type ChallengeStageProps = {
  fen: string;
  /** Accessible name of the board. */
  boardLabel: string;
  orientation: "w" | "b";
  /** The share page dims the board until the friend joins. */
  dimmed?: boolean;
  top: React.ReactNode;
  bottom: React.ReactNode;
  aside: React.ReactNode;
  testId: string;
  /** The page state (for specs and the design-state coverage). */
  state: string;
  /** The tab's socket state (`data-socket`): specs wait for "live" before an action whose answer comes over it. */
  socket?: string;
};

export function ChallengeStage({ fen, boardLabel, orientation, dimmed, top, bottom, aside, testId, state, socket }: ChallengeStageProps) {
  return (
    <div className="ch-root" data-rc-challenge="" data-testid={testId} data-state={state} data-socket={socket}>
      <BoardStage
        label="Board"
        asideWidth="hub"
        top={top}
        bottom={bottom}
        board={
          <div className={cn("ch-board")} data-dimmed={dimmed ? "" : undefined}>
            <StaticBoard fen={fen} label={boardLabel} orientation={orientation} data-testid="challenge-board" />
          </div>
        }
        aside={aside}
      />
    </div>
  );
}

/** The aside: a scroll region with the copy, and the footer with the actions (absent when there are none). */
export function ChallengeAside({ children, footer, label }: { children: React.ReactNode; footer?: React.ReactNode; label: string }) {
  return (
    <div className="ch-side">
      {/* Focusable: on a short screen the copy scrolls inside this region, and keyboard users must reach it (axe). */}
      <div className="ch-scroll rc-scroll" role="region" aria-label={label} tabIndex={0}>
        {children}
      </div>
      {footer ? <div className="ch-foot">{footer}</div> : null}
    </div>
  );
}
