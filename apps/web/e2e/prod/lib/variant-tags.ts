// Rows of the smoke matrix that do not exist in the chosen launch variant are skipped by tag (phase-13 plan §12.3,
// §2.4, D20). The variant comes from REPO/launch/variant.json (or PROD_SMOKE_VARIANT); its `smokeTags` lists the area
// tags that exist. Every other area tag becomes the config's grepInvert.
import { readVariantFile, selectedVariantId, VARIANT_IDS, type VariantId } from "../../../scripts/launch/lib/variant";

type Env = Record<string, string | undefined>;

/** Every area tag a prod spec may carry (the union of the variants' smokeTags, without the suite tag). */
export const AREA_TAGS = [
  "@smoke-public",
  "@smoke-auth",
  "@smoke-system",
  "@smoke-member",
  "@smoke-weakness",
  "@smoke-learn",
  "@smoke-play",
  "@smoke-tournaments",
  "@smoke-legacy",
] as const;
export type AreaTag = (typeof AREA_TAGS)[number];

export function variantOf(env: Env = process.env): VariantId {
  const forced = env.PROD_SMOKE_VARIANT;
  if (forced) {
    if (!(VARIANT_IDS as readonly string[]).includes(forced)) throw new Error(`PROD_SMOKE_VARIANT must be one of ${VARIANT_IDS.join(", ")}`);
    return forced as VariantId;
  }
  return selectedVariantId();
}

/** The area tags of `smokeTags` that are NOT in the variant (pure, for the unit test). */
export function excludedAreaTags(smokeTags: readonly string[]): AreaTag[] {
  for (const t of smokeTags) {
    if (t !== "@prod-smoke" && !(AREA_TAGS as readonly string[]).includes(t)) throw new Error(`unknown smoke tag ${t} in the variant file`);
  }
  return AREA_TAGS.filter((t) => !smokeTags.includes(t));
}

/** A grepInvert that drops every test carrying an excluded area tag (whole tag, not a prefix of a longer one). */
export function grepInvertFor(excluded: readonly string[]): RegExp | undefined {
  if (excluded.length === 0) return undefined;
  return new RegExp(`(?:${excluded.map((t) => t.replace(/[-]/g, "\\-")).join("|")})(?![\\w-])`);
}

export function variantGrepInvert(env: Env = process.env): { variant: VariantId; excluded: AreaTag[]; grepInvert: RegExp | undefined } {
  const variant = variantOf(env);
  const excluded = excludedAreaTags(readVariantFile(variant).smokeTags);
  return { variant, excluded, grepInvert: grepInvertFor(excluded) };
}
