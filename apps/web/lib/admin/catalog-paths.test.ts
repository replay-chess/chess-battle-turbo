import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { tagsFor } from "@/lib/catalog/tags";
import { catalogPathsForTags, revalidateCatalogPaths } from "./catalog-paths";

describe("catalogPathsForTags (regression: position-page-stale-after-admin-save)", () => {
  it("a position write purges its page, the list, the sitemap and both legends' pages", () => {
    const tags = tagsFor({ kind: "position", slug: "byrne-fischer-1956", whiteLegendSlug: null, blackLegendSlug: "bobby-fischer" });
    assert.deepEqual(catalogPathsForTags(tags), [
      "/legends/positions",
      "/sitemap-positions.xml",
      "/legends/positions/byrne-fischer-1956",
      "/legends/bobby-fischer",
      "/legends",
      "/sitemap-legends.xml",
    ]);
  });

  it("old and new slugs of a renamed position, deduplicated; admin and unknown tags add nothing; bad slugs are skipped", () => {
    const tags = [...tagsFor({ kind: "position", slug: "old-name" }), ...tagsFor({ kind: "position", slug: "new-name" }), "admin:metrics", "openings"];
    const paths = catalogPathsForTags(tags);
    assert.ok(paths.includes("/legends/positions/old-name") && paths.includes("/legends/positions/new-name"));
    assert.equal(new Set(paths).size, paths.length);
    assert.ok(!paths.some((p) => p.includes("admin") || p.includes("openings")));
    assert.deepEqual(catalogPathsForTags(["position:../x", "legend:A b"]), []);
  });

  it("outside a Next request the purge is a no-op that never throws", async () => {
    await revalidateCatalogPaths(tagsFor({ kind: "position", slug: "opera-game" }));
  });
});
