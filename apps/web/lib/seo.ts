import type { Metadata } from "next";
import { publicOrigin } from "@/lib/public-origin";

/** The public origin of this deployment (fix-r22 B: NEXT_PUBLIC_SITE_URL, lib/public-origin.ts; was www.playchess.tech). */
export const BASE_URL = publicOrigin();

/**
 * Every page title ends "| ReplayChess" (the root layout's template). A layout that sets a plain string title resets
 * Next's template for every segment below it (fix-r5 F10, staging 2026-12-16: /train's "Train" left Puzzles, Weakness
 * profile, the bank session and Today's Training without the suffix), so createMetadata passes the template on.
 */
export const TITLE_TEMPLATE = "%s | ReplayChess";

/** The longest <title> search results show in full (about 60 characters; seo-r1). */
export const TITLE_MAX = 60;
/** The longest page title before the template's " | ReplayChess" suffix still fits TITLE_MAX. */
export const PAGE_TITLE_MAX = TITLE_MAX - TITLE_TEMPLATE.replace("%s", "").length;
/** The meta description length search results show in full (about 155-160 characters). */
export const DESCRIPTION_MAX = 160;

/**
 * The first candidate that fits `max` characters (the page part of a title, before the suffix), else the shortest one.
 * For generated titles (legend, position and opening pages) whose names vary in length (seo-r1).
 */
export function fitTitle(candidates: readonly string[], max: number = PAGE_TITLE_MAX): string {
  const fit = candidates.find((c) => c.length <= max);
  if (fit) return fit;
  return [...candidates].sort((a, b) => a.length - b.length)[0] ?? "";
}

/**
 * A meta description of at most `max` characters from free text (a bio, a blurb): whitespace collapsed; when too long,
 * cut after the last whole sentence that leaves at least 100 characters, else at the last word boundary with "…".
 */
export function metaDescription(text: string, max: number = DESCRIPTION_MAX): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const head = clean.slice(0, max);
  const sentence = Math.max(head.lastIndexOf(". "), head.lastIndexOf("! "), head.lastIndexOf("? "));
  if (sentence >= 100) return head.slice(0, sentence + 1);
  const space = clean.slice(0, max - 1).lastIndexOf(" ");
  return `${clean.slice(0, space > 0 ? space : max - 1).replace(/[\s,;:.\u2013\u2014-]+$/, "")}…`;
}

/** Escapes </script> sequences to prevent XSS in JSON-LD script tags */
export function safeJsonLd(obj: unknown): string {
  return JSON.stringify(obj).replace(/</g, "\\u003c");
}

interface CreateMetadataOptions {
  title: string;
  description: string;
  path: string;
  ogImage?: string;
  noIndex?: boolean;
  ogType?: "legend" | "opening" | "blog" | "profile";
  ogTitle?: string;
  noFollow?: boolean;
}

export function createMetadata({
  title,
  description,
  path,
  ogImage,
  noIndex = false,
  ogType,
  ogTitle,
  noFollow = true,
}: CreateMetadataOptions): Metadata {
  const url = `${BASE_URL}${path}`;

  const resolvedOgImage =
    ogImage ??
    (ogType && ogTitle
      ? `/og?title=${encodeURIComponent(ogTitle)}&type=${encodeURIComponent(ogType)}`
      : "/og-image.jpg");

  return {
    // { default, template }: the same title for this segment (the parent's template still applies to `default`), and
    // the template handed on to the segments below (a plain string would reset it).
    title: { default: title, template: TITLE_TEMPLATE },
    description,
    alternates: { canonical: url },
    openGraph: {
      title,
      description,
      url,
      siteName: "ReplayChess",
      images: [
        {
          url: resolvedOgImage,
          width: 1200,
          height: 630,
          alt: title,
        },
      ],
      type: "website",
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [resolvedOgImage],
    },
    ...(noIndex && { robots: { index: false, follow: !noFollow } }),
  };
}
