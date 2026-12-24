// The legal documents as data (docs/native R28, docs/native/BACKEND-COMPLIANCE.md C4): what an app draws as native
// text. Source: WEB/content/legal/*.ts, the same documents the website's pages render; handler:
// WEB/app/api/content/legal/[id]/route.ts. Help has its own document, `GET /api/help`.
import { z } from "zod";

export const LEGAL_CONTENT_IDS = ["terms", "privacy", "cookies", "licenses", "delete-account"] as const;
export const LegalContentId = z.enum(LEGAL_CONTENT_IDS);
export type LegalContentId = z.infer<typeof LegalContentId>;

export const LegalContentParams = z.strictObject({ id: LegalContentId });
export type LegalContentParams = z.infer<typeof LegalContentParams>;

/**
 * Who reads: `app` leaves out what an app may not show (the website's prices, checkout and guarantee, links to
 * /pricing). It is the default, so a client that forgets the parameter never shows them.
 */
export const LEGAL_AUDIENCES = ["app", "web"] as const;
export const LegalAudience = z.enum(LEGAL_AUDIENCES);
export type LegalAudience = z.infer<typeof LegalAudience>;

export const LegalContentQuery = z.strictObject({
  audience: LegalAudience.default("app"),
  /** With `audience=app`: only this platform's store is named in the Terms. Without it both are. Ignored for `web`. */
  platform: z.enum(["ios", "android"]).optional(),
});
export type LegalContentQuery = z.infer<typeof LegalContentQuery>;

/**
 * A run of text; with `href` a link: a path of this site (apps send it through their deep-link table, and open
 * `/terms`, `/privacy`, `/cookies`, `/licenses` and `/delete-account` as their own native page), `https:` or `mailto:`.
 */
export const LegalRun = z.object({
  text: z.string().min(1).max(4_000),
  href: z.string().regex(/^(?:\/(?!\/)|https:\/\/|mailto:)/).max(300).optional(),
});
export type LegalRun = z.infer<typeof LegalRun>;

/** A client leaves out a block whose `kind` it does not know. */
export const LegalBlock = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("paragraph"), runs: z.array(LegalRun).min(1) }),
  z.object({ kind: z.literal("list"), items: z.array(z.array(LegalRun).min(1)).min(1) }),
  z.object({
    kind: z.literal("table"),
    /** What the table lists (its accessible name). */
    caption: z.string().max(120),
    head: z.array(z.string().max(60)).min(1),
    /** Every row has one cell per head; a cell is a list of runs, empty for an empty cell. */
    rows: z.array(z.array(z.array(LegalRun))),
  }),
]);
export type LegalBlock = z.infer<typeof LegalBlock>;

export const LegalSectionView = z.object({
  /** The anchor `#<id>` of the page (`/privacy#ai-coach`). */
  id: z.string().max(48),
  title: z.string().max(120),
  blocks: z.array(LegalBlock).min(1),
});
export type LegalSectionView = z.infer<typeof LegalSectionView>;

/** `GET /api/content/legal/{id}`: the sections in display order; numbering is the client's. */
export const LegalContent = z.object({
  id: LegalContentId,
  audience: LegalAudience,
  title: z.string().max(120),
  description: z.string().max(300),
  /** The dates as the owner wrote them; null until then. */
  updated: z.string().max(60).nullable(),
  effective: z.string().max(60).nullable(),
  sections: z.array(LegalSectionView).min(1),
});
export type LegalContent = z.infer<typeof LegalContent>;
