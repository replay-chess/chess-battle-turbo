// The arena's position with its story (phase-12 plan §4.3 "Round 1 position", §4.2 the join board): a MiniBoard (the
// article squares, Black-to-move positions flipped) and the label, the note and the study line.
import type { PositionView } from "@repo/contracts/http/tournaments";
import { MiniBoard } from "@/components/board/MiniBoard";
import { positionLabel } from "../copy";

export function PositionBoard({ position, size, className }: { position: PositionView; size: number; className?: string }) {
  // The width is a CSS variable (not an inline width) so the layout classes (`tn-poscard__board`, `tn-aside__board`)
  // can shrink the board in the stacked layouts; the SVG fills the box.
  return (
    <span className={className ? `tn-mb ${className}` : "tn-mb"} style={{ "--tn-mb": `${size}px` } as React.CSSProperties}>
      <MiniBoard fen={position.fen} orientation={position.sideToMove} size={size} label={positionLabel(position.label, position.sideToMove)} testId="position-board" />
    </span>
  );
}

export function PositionCard({ position, eyebrow, study }: { position: PositionView; eyebrow: string; study?: string | null }) {
  const side = position.sideToMove === "w" ? "White" : "Black";
  return (
    <div className="tn-poscard" data-testid="position-card">
      <PositionBoard position={position} size={168} className="tn-poscard__board" />
      <div className="tn-poscard__txt">
        <span className="tn-lbl">{eyebrow}</span>
        <span style={{ fontWeight: 500, fontSize: "1.0625rem" }}>{position.label}</span>
        <span className="tn-soft tn-small">
          {position.note ?? `${side} to move.`}
          {study ? ` ${study}` : null}
        </span>
      </div>
    </div>
  );
}
