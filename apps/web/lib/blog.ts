import "server-only";

import { cache } from "react";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  BLOG_CATEGORIES,
  type BlogAuthor,
  type BlogCategory,
  type BlogPostMetadata,
  type BlogPostSummary,
} from "@/lib/blog-types";
import { headingsOfSource } from "@/lib/blog-headings";
import { BASE_URL, PAGE_TITLE_MAX } from "@/lib/seo";
import {
  filterBlogPostsByTag,
  normalizeBlogTag,
  summarizeBlogTags,
} from "@/lib/blog-tags";

const CONTENT_DIRECTORY = path.join(process.cwd(), "content", "blog");
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const WORDS_PER_MINUTE = 225;

const imageSchema = z.object({
  src: z.string().startsWith("/"),
  alt: z.string().trim().min(8),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});

const tagsSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1)
      .transform((tag) => tag.replace(/\s+/g, " ")),
  )
  .min(1)
  .max(8)
  .superRefine((tags, context) => {
    const seen = new Set<string>();
    for (const [index, tag] of tags.entries()) {
      const normalized = normalizeBlogTag(tag);
      if (seen.has(normalized)) {
        context.addIssue({
          code: "custom",
          message: `Duplicate tag "${tag}". Tags are case-insensitive.`,
          path: [index],
        });
      }
      seen.add(normalized);
    }
  });

const metadataSchema = z.object({
  title: z.string().trim().min(10).max(110),
  // seo-r1: the <title> part before " | ReplayChess" fits 60 characters in all (lib/seo.ts PAGE_TITLE_MAX).
  seoTitle: z.string().trim().min(10).max(PAGE_TITLE_MAX).optional(),
  description: z.string().trim().min(50).max(180),
  publishedAt: z.iso.date(),
  updatedAt: z.iso.date().optional(),
  category: z.enum(
    Object.keys(BLOG_CATEGORIES) as [BlogCategory, ...BlogCategory[]],
  ),
  authorId: z.string().trim().min(1),
  heroImage: imageSchema,
  tags: tagsSchema,
  featured: z.boolean().optional(),
  draft: z.boolean().optional(),
  // Phase 11 (S6/S7): optional board and catalogue link of the v3 blog (StaticBoard.test.ts checks every FEN is legal).
  fen: z
    .string()
    .trim()
    .regex(/^([pnbrqkPNBRQK1-8]{1,8}\/){7}[pnbrqkPNBRQK1-8]{1,8} [wb] (-|[KQkq]{1,4}) (-|[a-h][36]) \d+ \d+$/)
    .optional(),
  orientation: z.enum(["white", "black"]).optional(),
  positionSlug: z.string().regex(SLUG_PATTERN).max(120).optional(),
});

export const BLOG_AUTHORS: Record<string, BlogAuthor> = {
  "rohit-pandit": {
    id: "rohit-pandit",
    name: "Rohit Pandit",
    bio: "A chess nerd trying to turn chess lovers into chess nerds.",
    profilePath: "/blog/author/rohit-pandit",
    socialUrl: "https://x.com/anaestheticdev",
    image: {
      src: "/images/authors/rohit-pandit.webp",
      alt: "Rohit Pandit, author at ReplayChess",
      width: 512,
      height: 512,
    },
  },
  // seo-r1: the house byline for articles written by the team rather than one person. It has no author page: the byline
  // links to /about, and the article's JSON-LD names the site's Organization (app/_p11/root.p11-on.tsx).
  "replay-chess": {
    id: "replay-chess",
    name: "ReplayChess",
    bio: "The team building ReplayChess, the AI chess coach built from your own games.",
    profilePath: "/about",
    socialUrl: "https://x.com/anaestheticdev",
    image: {
      src: "/chess-logo-bnw.png",
      alt: "The ReplayChess logo",
      width: 500,
      height: 500,
    },
    kind: "organization",
  },
};

/** Whether the author has a /blog/author/<id> page (people only; seo-r1). */
export function hasAuthorPage(author: BlogAuthor): boolean {
  return author.kind !== "organization";
}

/** The article's JSON-LD `author`: the Person, or a reference to the site's Organization for the house byline. */
export function authorJsonLd(author: BlogAuthor): Record<string, unknown> {
  if (author.kind === "organization") {
    return { "@type": "Organization", "@id": `${BASE_URL}/#organization`, name: author.name, url: BASE_URL };
  }
  return { "@type": "Person", name: author.name, url: `${BASE_URL}${author.profilePath}`, sameAs: [author.socialUrl] };
}

type MdxModule = {
  default: React.ComponentType;
  metadata?: unknown;
};

export interface BlogPost extends BlogPostSummary {
  Content: React.ComponentType;
}

function isPublished(metadata: BlogPostMetadata): boolean {
  return !metadata.draft;
}

function assertKnownAuthor(authorId: string, slug: string) {
  if (!BLOG_AUTHORS[authorId]) {
    throw new Error(
      `Blog post "${slug}" references unknown author "${authorId}".`,
    );
  }
}

async function getAllSlugs(): Promise<string[]> {
  const files = await readdir(CONTENT_DIRECTORY);
  const slugs = files
    .filter((file) => file.endsWith(".mdx"))
    .map((file) => file.slice(0, -4));

  const invalidSlug = slugs.find((slug) => !SLUG_PATTERN.test(slug));
  if (invalidSlug) {
    throw new Error(
      `Invalid blog slug "${invalidSlug}". Use lowercase kebab-case filenames.`,
    );
  }

  if (new Set(slugs).size !== slugs.length) {
    throw new Error("Duplicate blog slugs found in content/blog.");
  }

  return slugs;
}

async function importPostModule(slug: string): Promise<MdxModule | null> {
  if (!SLUG_PATTERN.test(slug)) return null;

  try {
    return (await import(`@/content/blog/${slug}.mdx`)) as MdxModule;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "MODULE_NOT_FOUND" || code === "ENOENT") return null;
    throw error;
  }
}

function validateMetadata(slug: string, metadata: unknown): BlogPostMetadata {
  const parsed = metadataSchema.safeParse(metadata);
  if (!parsed.success) {
    throw new Error(
      `Invalid metadata in content/blog/${slug}.mdx:\n${z.prettifyError(parsed.error)}`,
    );
  }

  if (
    parsed.data.updatedAt &&
    parsed.data.updatedAt < parsed.data.publishedAt
  ) {
    throw new Error(`Blog post "${slug}" has updatedAt before publishedAt.`);
  }

  assertKnownAuthor(parsed.data.authorId, slug);
  return parsed.data;
}

function calculateReadTime(source: string): string {
  const prose = source
    .replace(/^export\s+const\s+metadata\s*=\s*\{[\s\S]*?^\};?\s*$/m, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/[#*_>`~[\](){}|-]/g, " ");
  const words = prose.trim().split(/\s+/).filter(Boolean).length;
  return `${Math.max(1, Math.ceil(words / WORDS_PER_MINUTE))} min read`;
}

async function readSource(slug: string): Promise<string> {
  const { readFile } = await import("node:fs/promises");
  return readFile(path.join(CONTENT_DIRECTORY, `${slug}.mdx`), "utf8");
}

export const getBlogPostBySlug = cache(
  async (slug: string, includeDraft = false): Promise<BlogPost | null> => {
    const postModule = await importPostModule(slug);
    if (!postModule) return null;

    const metadata = validateMetadata(slug, postModule.metadata);
    if (!includeDraft && !isPublished(metadata)) return null;

    return {
      ...metadata,
      slug,
      readTime: calculateReadTime(await readSource(slug)),
      Content: postModule.default,
    };
  },
);

export const getBlogPosts = cache(async (): Promise<BlogPostSummary[]> => {
  const slugs = await getAllSlugs();
  const posts = await Promise.all(
    slugs.map(async (slug) => {
      const postModule = await importPostModule(slug);
      if (!postModule) throw new Error(`Could not import blog post "${slug}".`);
      const metadata = validateMetadata(slug, postModule.metadata);
      if (!isPublished(metadata)) return null;
      return {
        ...metadata,
        slug,
        readTime: calculateReadTime(await readSource(slug)),
      } satisfies BlogPostSummary;
    }),
  );

  return posts
    .filter((post): post is BlogPostSummary => post !== null)
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
});

export async function getFeaturedBlogPost(): Promise<BlogPostSummary | null> {
  const posts = await getBlogPosts();
  return posts.find((post) => post.featured) ?? posts[0] ?? null;
}

export async function getPostsByCategory(category: BlogCategory) {
  return (await getBlogPosts()).filter((post) => post.category === category);
}

export async function getPostsByAuthor(authorId: string) {
  return (await getBlogPosts()).filter((post) => post.authorId === authorId);
}

export async function getPostsByTag(tag: string) {
  return filterBlogPostsByTag(await getBlogPosts(), tag);
}

export async function getBlogTags() {
  return summarizeBlogTags(await getBlogPosts());
}

export async function getRelatedPosts(post: BlogPostSummary, limit = 3) {
  const tags = new Set(post.tags.map(normalizeBlogTag));
  return (await getBlogPosts())
    .filter((candidate) => candidate.slug !== post.slug)
    .map((candidate) => ({
      post: candidate,
      score:
        (candidate.category === post.category ? 10 : 0) +
        candidate.tags.filter((tag) => tags.has(normalizeBlogTag(tag))).length,
    }))
    .filter(({ score }) => score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.post.publishedAt.localeCompare(a.post.publishedAt),
    )
    .slice(0, limit)
    .map(({ post: candidate }) => candidate);
}

/** Phase 11 (S7): the article's h2 headings for the table of contents. */
export async function getBlogPostHeadings(slug: string): Promise<{ id: string; text: string }[]> {
  if (!SLUG_PATTERN.test(slug)) return [];
  return headingsOfSource(await readSource(slug));
}

export function isBlogCategory(value: string): value is BlogCategory {
  return value in BLOG_CATEGORIES;
}

export function getBlogAuthor(authorId: string): BlogAuthor {
  const author = BLOG_AUTHORS[authorId];
  if (!author) throw new Error(`Unknown blog author "${authorId}".`);
  return author;
}
