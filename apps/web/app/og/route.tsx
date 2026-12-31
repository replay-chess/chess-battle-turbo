// The generic social card (`/og?title=&subtitle=&type=`). Its design and helpers live in lib/og (phase-03 plan §3.2),
// shared with the share image `/r/<code>/og`, which falls back to this same card for a revoked, expired or unknown link.
//
// Phase 8 (plan S2 SEO row, §9.4; IC §4.1): `type=position&fen=<FEN>&orient=w|b&title=&subtitle=[&v=<catalogVersion>]`
// draws the legend position on the warm article board (components/learn/og/board-svg.ts `boardModel`, the same
// geometry and colours as the catalogue's mini boards) beside the title. The FEN is validated (lib/seo/og-position.ts);
// an invalid one falls back to the generic card. The image is a pure function of its URL (`v` only busts caches).
import type { ReactElement } from "react";
import { ImageResponse } from "next/og";
import { NextRequest } from "next/server";
import { BOARD_COLORS_PAPER, boardModel, pieceHref } from "@/components/learn/og/board-svg";
import { genericCard } from "@/lib/og/cards";
import { genericCardInput, OG_DOMAIN, OG_HEIGHT, OG_WIDTH, OG_WORDMARK, PAPER } from "@/lib/og/theme";
import { positionCardInput, positionTitleSize, type PositionCardInput } from "@/lib/seo/og-position";

/**
 * Board size and piece inset of the card. §9.4 caps the PNG at 80 KB: the painted piece images are most of the bytes
 * (a 510 px board with the mini boards' 0.05 inset measured 115 KB for the KT position), so the card's board is 420 px
 * with a 0.08 inset (KT 77 KB, the 32-piece start position 65 KB; e2e asserts the cap).
 */
const BOARD = 420;
const INSET = 0.08;

/** The position card: the board left (64 absolutely placed squares, satori has no grid), the facts right. */
function positionCard(input: PositionCardInput, origin: string): ReactElement {
  const { cells, pieces } = boardModel(input.fen, { orientation: input.orientation });
  const s = BOARD / 8;
  const piece = s * (1 - 2 * INSET);
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        backgroundColor: PAPER.bg,
        padding: "60px",
        gap: "56px",
        fontFamily: "sans-serif",
        color: PAPER.ink,
      }}
    >
      <div style={{ display: "flex", position: "relative", width: BOARD, height: BOARD, flex: "none", alignSelf: "center" }}>
        {cells.map((c) => (
          <div
            key={c.sq}
            style={{
              position: "absolute",
              left: c.col * s,
              top: c.row * s,
              width: s,
              height: s,
              display: "flex",
              backgroundColor: c.dark ? BOARD_COLORS_PAPER.dark : BOARD_COLORS_PAPER.light,
            }}
          />
        ))}
        {pieces.map((p) => (
          // eslint-disable-next-line @next/next/no-img-element -- satori renders plain <img> only
          <img
            key={p.sq}
            src={pieceHref(p.piece, origin)}
            width={piece}
            height={piece}
            alt=""
            style={{ position: "absolute", left: (p.col + INSET) * s, top: (p.row + INSET) * s }}
          />
        ))}
      </div>
      <div style={{ display: "flex", flexDirection: "column", flex: 1, minWidth: 0, justifyContent: "space-between" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
            <span style={{ fontSize: 34 }}>{OG_WORDMARK}</span>
            <span style={{ fontSize: 16, letterSpacing: "0.12em", textTransform: "uppercase", color: PAPER.soft }}>Legend Position</span>
          </div>
          <div style={{ height: 1, backgroundColor: PAPER.border, display: "flex" }} />
          <span style={{ fontSize: positionTitleSize(input.title), lineHeight: 1.15, fontWeight: 500 }}>{input.title}</span>
          {input.subtitle ? <span style={{ fontSize: 22, color: PAPER.soft, lineHeight: 1.35 }}>{input.subtitle}</span> : null}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            <div
              style={{
                width: 22,
                height: 22,
                display: "flex",
                backgroundColor: input.sideToMove === "w" ? PAPER.surface : PAPER.ink,
                border: `2px solid ${PAPER.ink}`,
              }}
            />
            <span style={{ fontSize: 24 }}>{input.toMove}</span>
          </div>
          <span style={{ fontSize: 16, letterSpacing: "0.1em", color: PAPER.soft }}>{OG_DOMAIN}</span>
        </div>
      </div>
    </div>
  );
}

export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  if (searchParams.get("type") === "position") {
    const input = positionCardInput({
      fen: searchParams.get("fen"),
      orient: searchParams.get("orient"),
      title: searchParams.get("title"),
      subtitle: searchParams.get("subtitle"),
    });
    if (input) return new ImageResponse(positionCard(input, request.nextUrl.origin), { width: OG_WIDTH, height: OG_HEIGHT });
  }
  const input = genericCardInput({
    title: searchParams.get("title"),
    subtitle: searchParams.get("subtitle"),
    type: searchParams.get("type"),
  });
  return new ImageResponse(genericCard(input), { width: OG_WIDTH, height: OG_HEIGHT });
}
