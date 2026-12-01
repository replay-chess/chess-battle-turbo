// The MDX map of builds with NEXT_PUBLIC_PUBLIC_V3 off: today's components, imported eagerly (exactly as before the
// Phase 11 split of mdx-components.tsx). Variant point: compiled only when the switch is off.
import type { MDXComponents } from "mdx/types";
import { InteractiveAnalysisBoardEmbed } from "@/app/(marketing)/blog/_components/InteractiveAnalysisBoardEmbed";
import { MoveSequencePreview } from "@/app/(marketing)/blog/_components/MoveSequencePreview";
import { baseMdxComponents } from "./mdx-shared";

export function useMDXComponents(components: MDXComponents): MDXComponents {
  return {
    ...baseMdxComponents({ InteractiveAnalysisBoard: InteractiveAnalysisBoardEmbed, MoveSequencePreview }),
    ...components,
  };
}
