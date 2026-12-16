import type { Metadata } from "next";

export const BASE_URL = "https://www.playchess.tech";

/**
 * Every page title ends "| ReplayChess" (the root layout's template). A layout that sets a plain string title resets
 * Next's template for every segment below it (fix-r5 F10, staging 2026-12-16: /train's "Train" left Puzzles, Weakness
 * profile, the bank session and Today's Training without the suffix), so createMetadata passes the template on.
 */
export const TITLE_TEMPLATE = "%s | ReplayChess";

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
