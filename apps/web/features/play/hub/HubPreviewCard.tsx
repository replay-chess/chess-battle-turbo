// iPad portrait (V3iPadPPlayHub `.pv`): the preview card above the options — the board (≈ 360 px), "Preview · 5+3",
// the position's name and line, and the Opponent / Time Control / Colour rows. Server compatible: no hooks.
import type { Side } from "@repo/contracts/socket/game";
import { StaticBoard } from "@/components/board/StaticBoard";

export type HubPreviewCardProps = {
  fen: string;
  boardLabel: string;
  orientation: Side;
  tc: string;
  group: string;
  name: string;
  sub: string;
  opponentName: string;
  opponentSub: string;
  colour: string;
};

export function HubPreviewCard({ fen, boardLabel, orientation, tc, group, name, sub, opponentName, opponentSub, colour }: HubPreviewCardProps) {
  return (
    <section className="hub-pv" aria-label="Preview" data-testid="hub-preview-card">
      <div className="hub-pv__b">
        <StaticBoard fen={fen} label={boardLabel} orientation={orientation} data-testid="hub-preview-board" />
      </div>
      <div className="hub-pv__t">
        <span className="hub-lbl">Preview · {tc}</span>
        <span className="hub-serif hub-pv__name">{name}</span>
        <span className="hub-soft hub-pv__sub">{sub}</span>
        <dl className="hub-kv">
          <div>
            <dt className="hub-soft">Opponent</dt>
            <dd>
              <span className="hub-kv__strong">vs {opponentName}</span>
              <span className="hub-soft hub-kv__small">{opponentSub}</span>
            </dd>
          </div>
          <div>
            <dt className="hub-soft">Time Control</dt>
            <dd className="hub-mono">
              {group} {tc}
            </dd>
          </div>
          <div>
            <dt className="hub-soft">Colour</dt>
            <dd>{colour}</dd>
          </div>
        </dl>
      </div>
    </section>
  );
}
