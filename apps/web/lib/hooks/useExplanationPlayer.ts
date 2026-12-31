"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import { Chess, Square, Color } from "chess.js";

// ===== Types =====

interface ExplanationVisual {
  type: "highlight" | "arrow" | "showMove" | "clearVisuals" | "resetBoard"
    | "undoMoves" | "annotateSquare" | "annotate" | "showEvalBar";
  squares?: string[];
  color?: string;
  from?: string;
  to?: string;
  san?: string;
  count?: number;
  square?: string;
  symbol?: string;
  icon?: string;
  score?: number;
  description?: string;
}

interface ExplanationSegment {
  visuals: ExplanationVisual[];
  narration: string;
}

export interface ExplanationData {
  fen: string;
  segments: ExplanationSegment[];
  generatedAt?: string;
}

export interface HighlightGroup {
  squares: Square[];
  color: string;
}

export interface ArrowData {
  from: Square;
  to: Square;
  color: string;
}

export interface SquareAnnotation {
  square: Square;
  symbol: string; // "!!", "!", "best", "excellent", "good", "book", "?!", "?", "??", "miss"
  icon?: string;  // e.g. "brilliant_128x.png" — rendered from /board_icons/128x/
  color?: string; // hex color for icon-based annotations
}

export interface EvalBarData {
  score: number;       // centipawns, positive = White advantage
  description: string; // human-readable
}

type PieceInfo = {
  square: Square;
  type: "p" | "n" | "b" | "r" | "q" | "k";
  color: "w" | "b";
} | null;

// ===== Hook =====

/**
 * Steps through an authored explanation segment by segment: the board, highlights, arrows, annotations and eval bar
 * after every visual up to the current segment. The segment's text is read on screen.
 */
export function useExplanationPlayer(explanation: ExplanationData | null) {
  const [currentSegmentIndex, setCurrentSegmentIndex] = useState(0);
  const [activeHighlights, setActiveHighlights] = useState<HighlightGroup[]>([]);
  const [activeArrows, setActiveArrows] = useState<ArrowData[]>([]);
  const [activeAnnotations, setActiveAnnotations] = useState<SquareAnnotation[]>([]);
  const [evalBar, setEvalBar] = useState<EvalBarData | null>(null);
  const [board, setBoard] = useState<PieceInfo[][]>([]);
  const [turn, setTurn] = useState<Color>("w");
  const [lastMove, setLastMove] = useState<{ from: Square; to: Square } | null>(null);

  const chessRef = useRef<Chess | null>(null);
  const moveHistoryRef = useRef<string[]>([]); // FENs for undo support
  const processedSegmentRef = useRef<number>(-1);

  const originalFen = explanation?.fen || "";
  const segments = explanation?.segments || [];
  const totalSegments = segments.length;

  // Initialize chess instance and board
  useEffect(() => {
    if (!originalFen) {
      setBoard([]);
      return;
    }
    const chess = new Chess(originalFen);
    chessRef.current = chess;
    moveHistoryRef.current = [originalFen];
    setBoard(chess.board());
    setActiveHighlights([]);
    setActiveArrows([]);
    setActiveAnnotations([]);
    setEvalBar(null);
    setLastMove(null);
    setCurrentSegmentIndex(0);
    processedSegmentRef.current = -1;
  }, [originalFen]);

  // Helper: process a single visual command
  const applyVisual = useCallback(
    (visual: ExplanationVisual): void => {
      switch (visual.type) {
        case "clearVisuals":
          setActiveHighlights([]);
          setActiveArrows([]);
          setActiveAnnotations([]);
          setLastMove(null);
          break;

        case "resetBoard": {
          const chess = new Chess(originalFen);
          chessRef.current = chess;
          moveHistoryRef.current = [originalFen];
          setBoard(chess.board());
          setLastMove(null);
          setActiveAnnotations([]);
          setEvalBar(null);
          break;
        }

        case "highlight":
          if (visual.squares) {
            setActiveHighlights((prev) => [
              ...prev,
              { squares: visual.squares as Square[], color: visual.color || "yellow" },
            ]);
          }
          break;

        case "arrow":
          if (visual.from && visual.to) {
            setActiveArrows((prev) => [
              ...prev,
              {
                from: visual.from as Square,
                to: visual.to as Square,
                color: visual.color || "yellow",
              },
            ]);
          }
          break;

        case "showMove": {
          if (visual.san && chessRef.current) {
            const san = visual.san;
            try {
              // Try SAN first (e.g. "Nxh6+"), fall back to UCI (e.g. "g2h3")
              let move;
              try {
                move = chessRef.current.move(san);
              } catch {
                const from = san.slice(0, 2) as Square;
                const to = san.slice(2, 4) as Square;
                const promotion = san.length > 4 ? san[4] : undefined;
                move = chessRef.current.move({ from, to, promotion: promotion as "q" | "r" | "b" | "n" | undefined });
              }
              if (move) {
                moveHistoryRef.current.push(chessRef.current.fen());
                setBoard(chessRef.current.board());
                setLastMove({ from: move.from as Square, to: move.to as Square });
              }
            } catch {
              // Invalid move — skip
            }
          }
          break;
        }

        case "undoMoves": {
          if (chessRef.current) {
            const count = visual.count || 1;
            for (let i = 0; i < count; i++) {
              chessRef.current.undo();
              if (moveHistoryRef.current.length > 1) {
                moveHistoryRef.current.pop();
              }
            }
            setBoard(chessRef.current.board());
            setLastMove(null);
            setActiveAnnotations([]);
          }
          break;
        }

        case "annotate":
        case "annotateSquare":
          if (visual.square && visual.symbol) {
            setActiveAnnotations((prev) => [
              ...prev,
              { square: visual.square as Square, symbol: visual.symbol!, icon: visual.icon, color: visual.color },
            ]);
          }
          break;

        case "showEvalBar":
          if (visual.score !== undefined) {
            setEvalBar({
              score: visual.score,
              description: visual.description || "",
            });
          }
          break;
      }
    },
    [originalFen]
  );

  // Reset board and visuals to beginning state for a target segment
  const resetToSegment = useCallback(
    (targetIndex: number) => {
      if (!originalFen || segments.length === 0) return;

      const chess = new Chess(originalFen);
      chessRef.current = chess;
      moveHistoryRef.current = [originalFen];
      setActiveHighlights([]);
      setActiveArrows([]);
      setActiveAnnotations([]);
      setEvalBar(null);
      setLastMove(null);

      // Replay all visuals from segment 0 to targetIndex-1
      for (let i = 0; i < targetIndex; i++) {
        const seg = segments[i];
        if (!seg) continue;
        for (const visual of seg.visuals) {
          applyVisual(visual);
        }
      }

      // The target segment: its other visuals first, then its moves in array order (= legal chess order)
      const targetSegment = segments[targetIndex];
      if (targetSegment) {
        for (const visual of targetSegment.visuals) {
          if (visual.type !== "showMove") applyVisual(visual);
        }
        for (const visual of targetSegment.visuals) {
          if (visual.type === "showMove") applyVisual(visual);
        }
      }

      setBoard(chessRef.current!.board());
      setCurrentSegmentIndex(targetIndex);
      processedSegmentRef.current = targetIndex;
    },
    [originalFen, segments, applyVisual]
  );

  const seekToSegment = useCallback(
    (index: number) => {
      if (index < 0 || index >= totalSegments) return;
      resetToSegment(index);
    },
    [totalSegments, resetToSegment]
  );

  const nextSegment = useCallback(() => {
    const next = Math.min(currentSegmentIndex + 1, totalSegments - 1);
    seekToSegment(next);
  }, [currentSegmentIndex, totalSegments, seekToSegment]);

  const prevSegment = useCallback(() => {
    const prev = Math.max(currentSegmentIndex - 1, 0);
    seekToSegment(prev);
  }, [currentSegmentIndex, seekToSegment]);

  // Process first segment on load: its visuals apply immediately
  useEffect(() => {
    if (segments.length > 0 && processedSegmentRef.current === -1 && originalFen) {
      processedSegmentRef.current = 0;
      const segment = segments[0];
      if (segment) {
        for (const visual of segment.visuals) applyVisual(visual);
      }
    }
  }, [segments, originalFen, applyVisual]);

  // Sync turn whenever board position changes
  useEffect(() => {
    if (chessRef.current) setTurn(chessRef.current.turn());
  }, [board]);

  return {
    board,
    turn,
    highlights: activeHighlights,
    arrows: activeArrows,
    annotations: activeAnnotations,
    evalBar,
    lastMove,

    seekToSegment,
    nextSegment,
    prevSegment,

    currentSegmentIndex,
    totalSegments,

    explanation,
  };
}
