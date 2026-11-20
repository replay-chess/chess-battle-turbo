// The error pages' illustration (phase-11 plan §4 S16/S17; boards V3Error404 / V3Error500 `.s5-mb`): a 2×2 board with
// the white king standing and the black king lying on its side (rotated −78°), the DS piece PNGs from
// public/chess-icons. 128 px (104 px on phones); hidden on short screens (max-height 700 px), as the boards do.
// Server-safe: no client code.
import Image from "next/image";
import { cn } from "@/lib/utils";

const BOARD = {
  background: "repeating-conic-gradient(#8a8a8a 0 25%, #e2e2e2 0 50%) 0 0 / 50% 50%",
  boxShadow: "0 2px 10px rgba(0, 0, 0, 0.12)",
} as const;
const SHADOW = "drop-shadow(0 2px 2px rgba(0, 0, 0, 0.35))";

export const FALLEN_KING_404_LABEL = "Illustration: a king lying on its side on a small chessboard";
export const FALLEN_KING_500_LABEL = "Illustration: a fallen king";

export function FallenKing({ label = FALLEN_KING_404_LABEL, className }: { label?: string; className?: string }) {
  return (
    <div
      role="img"
      aria-label={label}
      data-testid="fallen-king"
      className={cn("relative size-32 flex-none max-sm:size-26 vh700:hidden", className)}
      style={BOARD}
    >
      <Image
        src="/chess-icons/bk.png"
        alt=""
        width={56}
        height={56}
        className="absolute top-[53.125%] left-[53.125%] size-[43.75%]"
        style={{ transform: "rotate(-78deg)", filter: SHADOW }}
      />
      <Image src="/chess-icons/wk.png" alt="" width={56} height={56} className="absolute top-[3.125%] left-[3.125%] size-[43.75%]" style={{ filter: SHADOW }} />
    </div>
  );
}
