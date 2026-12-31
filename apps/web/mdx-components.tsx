// The MDX components (@next/mdx `useMDXComponents`). Phase 11 (WP-B) made this a variant point: the element map is
// components/mdx/mdx-shared.tsx, and the chess components come from components/mdx/mdx-map.p11-{off,on}.tsx (off:
// today's eager imports; on: lazy chunks, plan §9.1).
export { useMDXComponents } from "./components/mdx/mdx-map.p11-off";
export { ArticleImage, PositionLesson } from "./components/mdx/mdx-shared";
