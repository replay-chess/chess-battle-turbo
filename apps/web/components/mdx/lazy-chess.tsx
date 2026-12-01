"use client";

// Lazy chess modules of the v3 blog (phase-11 plan S7 "Interactive boards … loaded with next/dynamic", §9.1: no
// chess.js and no engine code in a marketing page's entry). Both keep server rendering (the article reads the same
// before hydration); the browser fetches their chunks after the page's own code.
// - LazyMoveSequencePreview: the inline move-sequence popover (chess.js).
// - LazyArticleStockfishProvider: the one engine context of an article (useStockfish), shared by its analysis boards
//   (InteractiveAnalysisBoardEmbed already loads each board itself as a lazy chunk).
import dynamic from "next/dynamic";

export const LazyMoveSequencePreview = dynamic(() =>
  import("@/app/(marketing)/blog/_components/MoveSequencePreview").then((m) => m.MoveSequencePreview),
);

export const LazyArticleStockfishProvider = dynamic(() =>
  import("@/app/(marketing)/blog/_components/ArticleStockfishProvider").then((m) => m.ArticleStockfishProvider),
);
