// The v3 blog's category navigation (phase-11 plan S6): links styled as the segmented control (V3BlogIndex `.seg`),
// `nav aria-label="Category"`, `aria-current="page"` on the current one. Server component; clicks are recorded by the
// index's telemetry island through `data-blog-cat`.
import Link from "next/link";
import { V3_BLOG_CATEGORIES } from "@/lib/blog-types";

const ITEMS = [{ slug: "all", label: "All", href: "/blog" }, ...V3_BLOG_CATEGORIES.map((c) => ({ slug: c.slug, label: c.label, href: `/blog/category/${c.slug}` }))];

export function CategoryNav({ current }: { current: string }) {
  return (
    <nav aria-label="Category" className="max-w-full overflow-x-auto" data-testid="blog-category-nav">
      <ul className="m-0 flex list-none border border-cb-border-strong bg-cb-surface p-0">
        {ITEMS.map((c) => (
          <li key={c.slug} className="border-r border-cb-border-strong last:border-r-0">
            <Link
              href={c.href}
              aria-current={c.slug === current ? "page" : undefined}
              data-blog-cat={c.slug}
              className="inline-flex min-h-[38px] items-center px-3.5 text-ui whitespace-nowrap text-cb-text-secondary no-underline hover:bg-cb-fill hover:text-cb-text aria-[current=page]:bg-cb-accent aria-[current=page]:text-cb-accent-fg pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:justify-center"
            >
              {c.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
