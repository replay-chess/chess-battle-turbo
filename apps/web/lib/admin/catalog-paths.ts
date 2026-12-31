// The public pages an admin position write must purge by PATH (phase-12 plan §7.3 ADM-4, §4.11), next to the tag purge
// of `afterAdminWrite`. A page that `next build` prerendered does not always carry the catalogue volume's tags in its
// cache entry (the volumes are read through `cache()` + `unstable_cache`, and a build worker that already read a volume
// for an earlier page records no tag for the next one: measured on `next start`, some of the five prerendered position
// pages had only their path tags), so `revalidateTag("position:<slug>")` alone can leave the public page a HIT with
// the old blurb forever. The path purge reaches the page whatever its entry holds. INTEGRATE-FULL, owner test row 2
// (regression: position-page-stale-after-admin-save). Pure mapping + a never-throwing purge.

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** The page paths behind a write's catalogue tags (`lib/catalog/tags.ts` grammar), deduplicated, in a stable order. */
export function catalogPathsForTags(tags: readonly string[]): string[] {
  const out: string[] = [];
  for (const tag of tags) {
    const [kind, slug] = tag.split(":", 2) as [string, string | undefined];
    if (slug !== undefined && !SLUG.test(slug)) continue;
    if (kind === "positions" && slug === undefined) out.push("/legends/positions", "/sitemap-positions.xml");
    else if (kind === "position" && slug) out.push(`/legends/positions/${slug}`);
    else if (kind === "legends" && slug === undefined) out.push("/legends", "/sitemap-legends.xml");
    else if (kind === "legend" && slug) out.push(`/legends/${slug}`);
  }
  return Array.from(new Set(out));
}

/**
 * Purges those paths. Await it in the route handler after the commit (Next flushes a handler's revalidations with its
 * response; never in route()'s `after()`). Outside a Next request (tests, scripts) there is no path cache: a no-op.
 */
export async function revalidateCatalogPaths(tags: readonly string[]): Promise<void> {
  const paths = catalogPathsForTags(tags);
  if (!paths.length) return;
  try {
    const { revalidatePath } = await import("next/cache");
    for (const p of paths) revalidatePath(p);
  } catch {
    // No incremental cache here; the tag purge already ran.
  }
}
