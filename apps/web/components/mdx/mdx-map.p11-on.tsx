// The MDX map of NEXT_PUBLIC_PUBLIC_V3 builds (phase-11 plan S7, §9.1): the move-sequence preview (chess.js) loads as its
// own chunk, so no blog page carries it in its entry (getBlogPosts imports every MDX module, so the index would
// otherwise ship it too); the analysis board embed already loads its board lazily. Server-rendered as before.
// Variant point: compiled in place of ./mdx-map.p11-off.tsx by config/build/p11.mjs.
import type { MDXComponents } from "mdx/types";
import { InteractiveAnalysisBoardEmbed } from "@/app/(marketing)/blog/_components/InteractiveAnalysisBoardEmbed";
import { LazyMoveSequencePreview } from "./lazy-chess";
import { baseMdxComponents } from "./mdx-shared";

export function useMDXComponents(components: MDXComponents): MDXComponents {
  return {
    ...baseMdxComponents({ InteractiveAnalysisBoard: InteractiveAnalysisBoardEmbed, MoveSequencePreview: LazyMoveSequencePreview }),
    ...components,
  };
}
