// revalidateCatalog (phase-08 plan §8.11): purges catalogue cache tags after a content change. Server only (Next's
// `revalidateTag`); called in `after()` by the legacy admin writes, by ADM-5 and by INT-R (the content scripts).
//
// The tags are deduplicated and checked against the INT-R grammar; each one is revalidated on its own, so one failure
// never skips the others. A failure is reported as `catalog.revalidate_failed {tags}` (Sentry warning) and returned,
// never thrown: a purge that did not happen must not turn a successful admin write into an error.
import * as Sentry from "@sentry/nextjs";
import { revalidateTag } from "next/cache";
import { logger } from "@/lib/logger";
import { CATALOG_TAG_RE, dedupeTags } from "./tags";

export type RevalidateDeps = {
  revalidate: (tag: string) => void;
  report: (failed: string[], err: unknown) => void;
};

const defaultDeps: RevalidateDeps = {
  revalidate: (tag) => revalidateTag(tag),
  report: (failed, err) => {
    logger.warn("catalog.revalidate_failed", { tags: failed.join(","), error: err instanceof Error ? err.message : String(err) });
    Sentry.captureMessage("catalog.revalidate_failed", { level: "warning", extra: { tags: failed } });
  },
};

let currentDeps: RevalidateDeps = defaultDeps;

/** Test seam (route and integration tests run outside Next, where `revalidateTag` has no store). Returns a restore. */
export function setRevalidateDeps(deps: RevalidateDeps): () => void {
  const previous = currentDeps;
  currentDeps = deps;
  return () => {
    currentDeps = previous;
  };
}

export type RevalidateOutcome = { revalidated: string[]; failed: string[] };

export function revalidateCatalog(tags: readonly string[], deps: RevalidateDeps = currentDeps): RevalidateOutcome {
  const unique = dedupeTags(tags);
  const invalid = unique.filter((t) => !CATALOG_TAG_RE.test(t));
  const revalidated: string[] = [];
  const failed: string[] = [...invalid];
  let lastError: unknown = invalid.length ? new Error(`invalid catalogue tag(s): ${invalid.join(", ")}`) : null;
  for (const tag of unique) {
    if (invalid.includes(tag)) continue;
    try {
      deps.revalidate(tag);
      revalidated.push(tag);
    } catch (err) {
      failed.push(tag);
      lastError = err;
    }
  }
  if (failed.length) deps.report(failed, lastError);
  return { revalidated, failed };
}
