// Phones (V3iPhonePlayHub / V3AndroidPlayHub): no large board; the summary card at the end of the options — a 96 px
// thumbnail, "Starting Position", the name, its line and "Blitz 5+3 · You play White". Server compatible: no hooks.
import type { Side } from "@repo/contracts/socket/game";
import { StaticBoard } from "@/components/board/StaticBoard";

export type HubSummaryCardProps = { fen: string; boardLabel: string; orientation: Side; name: string; sub: string; line: string };

export function HubSummaryCard({ fen, boardLabel, orientation, name, sub, line }: HubSummaryCardProps) {
  return (
    <section className="hub-sum" aria-label="Selected starting position" data-testid="hub-summary-card">
      <div className="hub-sum__b">
        <StaticBoard fen={fen} label={boardLabel} orientation={orientation} data-testid="hub-summary-board" />
      </div>
      <div className="hub-sum__t">
        <span className="hub-lbl">Starting Position</span>
        <span className="hub-sum__name">{name}</span>
        <span className="hub-soft hub-sum__sub">{sub}</span>
        <span className="hub-mono hub-sum__line">{line}</span>
      </div>
    </section>
  );
}
