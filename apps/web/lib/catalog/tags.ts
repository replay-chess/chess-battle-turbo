// Catalogue cache tags (phase-08 plan §8.11). Pure and client-safe (no imports).
//
// Every catalogue cache entry (the volumes, `getPositionForPlay`, `getLessonPayload`, the R2 explanation fetches) and
// every public page carries tags from this module, so one content change purges exactly what it touched:
//
// | entity   | tags                                                                                        |
// | legend   | legends, legend:<slug>, catalog-version                                                     |
// | position | positions, position:<slug>, legend:<whiteSlug>, legend:<blackSlug>, legends, catalog-version |
// | opening  | openings, openings:<letter>, opening:<slug>, catalog-version                                 |
// | lesson   | lessons, lesson:<slug>, legend:<legendSlug>, legends, catalog-version                        |
//
// A slug that is not known yet (a legacy admin write before B3 gave the row one) contributes no per-entity tag: the
// collection tags still purge every page that lists it.

export const CATALOG_VERSION_TAG = "catalog-version";

/** The INT-R tag grammar (`CT/http/catalog.ts` `CatalogTag`). */
export const CATALOG_TAG_RE = /^[a-z-]+(:[a-z0-9-]+)?$/;

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export type CatalogEntity =
  | { kind: "legend"; slug: string | null }
  | { kind: "position"; slug: string | null; whiteLegendSlug?: string | null; blackLegendSlug?: string | null }
  | { kind: "opening"; slug: string | null; eco: string | null }
  | { kind: "lesson"; slug: string | null; legendSlug: string | null };

const scoped = (prefix: string, slug: string | null | undefined): string[] =>
  slug && SLUG_RE.test(slug) ? [`${prefix}:${slug}`] : [];

/** The tags one entity's change must purge (§8.11), deduplicated, in a stable order. */
export function tagsFor(entity: CatalogEntity): string[] {
  let tags: string[];
  switch (entity.kind) {
    case "legend":
      tags = ["legends", ...scoped("legend", entity.slug)];
      break;
    case "position":
      tags = [
        "positions",
        ...scoped("position", entity.slug),
        ...scoped("legend", entity.whiteLegendSlug),
        ...scoped("legend", entity.blackLegendSlug),
        "legends",
      ];
      break;
    case "opening": {
      const letter = entity.eco?.trim().charAt(0).toLowerCase();
      tags = ["openings", ...(letter && /^[a-e]$/.test(letter) ? [`openings:${letter}`] : []), ...scoped("opening", entity.slug)];
      break;
    }
    case "lesson":
      tags = ["lessons", ...scoped("lesson", entity.slug), ...scoped("legend", entity.legendSlug), "legends"];
      break;
  }
  return dedupeTags([...tags, CATALOG_VERSION_TAG]);
}

/** Order-preserving dedupe of tag lists (and of the union of several entities' tags). */
export function dedupeTags(...lists: readonly (readonly string[])[]): string[] {
  return Array.from(new Set(lists.flat()));
}

/** Tags of the volumes (plan §8.10). Each volume also carries `catalog-version`, so that one tag rebuilds them all. */
export const VOLUME_TAGS = {
  legends: ["legends", "positions", "lessons", CATALOG_VERSION_TAG],
  positions: ["positions", CATALOG_VERSION_TAG],
  openings: (letter: string) => ["openings", `openings:${letter}`, CATALOG_VERSION_TAG],
  openingSlugIndex: ["openings", CATALOG_VERSION_TAG],
  lessons: ["lessons", CATALOG_VERSION_TAG],
} as const;
