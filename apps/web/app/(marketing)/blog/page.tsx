// `/blog` (phase-11 plan S6). A Phase 11 variant point (interface check R0.1-R0.3): NEXT_PUBLIC_PUBLIC_V3 off renders
// today's index (BlogIndexPage.p11-off.tsx, with its `?tag=` filter); on, the v3 index (BlogIndexPage.p11-on.tsx), a
// static page (D5) that does not read the query: `?tag=` URLs answer the index, canonical /blog.
import type { Metadata } from "next";
import { PUBLIC_V3 } from "@/lib/p11/switches";
import { createMetadata } from "@/lib/seo";
import { BlogIndexPage } from "./BlogIndexPage.p11-off";

interface Props {
  searchParams: Promise<{ tag?: string | string[] }>;
}

export const metadata: Metadata = PUBLIC_V3
  ? createMetadata({
      title: "Blog",
      description: "Legend games explained, openings, training ideas and product notes from ReplayChess.",
      path: "/blog",
      noFollow: false,
    })
  : {};

export default function BlogIndexRoute(props: Props) {
  return <BlogIndexPage {...props} />;
}
