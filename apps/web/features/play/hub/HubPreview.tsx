// The hub's preview (phase-09 plan §4.1 "Layout per device"; board V3PlayHub `.bcol`): the opponent and own bars and
// the static board (no chess.js, no input), plus the phone's opponent strip. Server compatible: no hooks.
import { StaticBoard } from "@/components/board/StaticBoard";
import type { Side } from "@repo/contracts/socket/game";
import type { BarCopy } from "./hub-copy";

export type HubBarProps = BarCopy & {
  /** Opponent bars use the dark avatar disc; the member's own bar the light one. */
  kind: "opponent" | "self";
  avatarUrl?: string | null;
  /** "1184" or "1184?" (own bar only). */
  rating?: string;
  /** The preset in the clock box ("5+3"). */
  clock: string;
  testId: string;
};

export function HubBar({ kind, initials, name, sub, avatarUrl, rating, clock, testId }: HubBarProps) {
  return (
    <div className="hub-bar" data-kind={kind} data-testid={testId}>
      <span className="hub-bar__av" aria-hidden="true">
        {avatarUrl ? (
          // A plain img: the avatar host (Clerk, Google) is not in next/image's list, and the bar is 32 px.
          // eslint-disable-next-line @next/next/no-img-element
          <img src={avatarUrl} alt="" width={32} height={32} referrerPolicy="no-referrer" />
        ) : (
          initials
        )}
      </span>
      <span className="hub-bar__nm">
        <span className="hub-bar__name">
          {name}
          {rating ? <span className="hub-mono hub-soft hub-bar__rt"> {rating}</span> : null}
        </span>
        {sub ? <span className="hub-bar__sub">{sub}</span> : null}
      </span>
      <span className="hub-bar__clk" aria-label={`Time control ${clock}`}>
        {clock}
      </span>
    </div>
  );
}

export function HubBoard({ fen, label, orientation, testId = "hub-board" }: { fen: string; label: string; orientation: Side; testId?: string }) {
  return (
    <div className="hub-board">
      <StaticBoard fen={fen} label={label} orientation={orientation} data-testid={testId} />
    </div>
  );
}

/** Phones (V3iPhonePlayHub): "vs Engine 5+3" over the opponent line, above the options. */
export function HubStrip({ initials, name, sub, clock }: BarCopy & { clock: string }) {
  return (
    <div className="hub-strip" data-testid="hub-strip">
      <span className="hub-bar__av hub-strip__av" aria-hidden="true">
        {initials}
      </span>
      <span className="hub-strip__t">
        <span className="hub-strip__name">
          vs {name} <span className="hub-mono hub-soft hub-strip__tc">{clock}</span>
        </span>
        <span className="hub-soft hub-strip__sub">{sub}</span>
      </span>
    </div>
  );
}
