// `/blog/[slug]` (phase-11 plan S7). A Phase 11 variant point: NEXT_PUBLIC_PUBLIC_V3 off renders today's article
// (BlogPostPage.p11-off.tsx); on, the v3 article (BlogPostPage.p11-on.tsx: contents, article boards, the rail). The
// static params and the metadata are the route's (unchanged) and live here.
import type { Metadata } from "next";
import { getBlogAuthor, getBlogPostBySlug, getBlogPosts } from "@/lib/blog";
import { BASE_URL } from "@/lib/seo";
import { BlogPostPage } from "./BlogPostPage.p11-off";

interface Props {
  params: Promise<{ slug: string }>;
}

const previewDrafts =
  process.env.NODE_ENV === "development" &&
  process.env.BLOG_PREVIEW_DRAFTS === "true";

export async function generateStaticParams() {
  return (await getBlogPosts()).map((post) => ({ slug: post.slug }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const post = await getBlogPostBySlug(slug, previewDrafts);
  if (!post)
    return {
      title: "Article Not Found",
      robots: { index: false, follow: false },
    };

  const canonical = `${BASE_URL}/blog/${post.slug}`;
  return {
    // seo-r1: the shorter seoTitle when the h1 would push the <title> past 60 characters.
    title: post.seoTitle ?? post.title,
    description: post.description,
    authors: [
      {
        name: getBlogAuthor(post.authorId).name,
        url: `${BASE_URL}${getBlogAuthor(post.authorId).profilePath}`,
      },
    ],
    alternates: {
      canonical,
      types: { "application/rss+xml": `${BASE_URL}/blog/rss.xml` },
    },
    openGraph: {
      title: post.title,
      description: post.description,
      url: canonical,
      siteName: "ReplayChess",
      type: "article",
      publishedTime: post.publishedAt,
      modifiedTime: post.updatedAt,
      authors: [getBlogAuthor(post.authorId).name],
      tags: post.tags,
      images: [
        {
          url: post.heroImage.src,
          width: post.heroImage.width,
          height: post.heroImage.height,
          alt: post.heroImage.alt,
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title: post.title,
      description: post.description,
      images: [post.heroImage.src],
    },
  };
}

export default function BlogPostRoute(props: Props) {
  return <BlogPostPage {...props} />;
}
