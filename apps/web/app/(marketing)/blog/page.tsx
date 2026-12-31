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
      // seo-r1: a title and description written for the searches the blog answers (≤ 60 / ≤ 160 characters).
      title: "Chess Blog: Famous Games and Openings",
      description: "Famous chess games explained move by move, opening ideas and training advice for club players, from the ReplayChess team.",
      path: "/blog",
      noFollow: false,
    })
  : {};

export default function BlogIndexRoute(props: Props) {
  return <BlogIndexPage {...props} />;
}
