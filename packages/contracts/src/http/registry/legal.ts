// The legal documents as data for the apps (docs/native R28). Handler: WEB/app/api/content/legal/[id]/route.ts.
import { defineEndpoint } from "../endpoint";
import { LegalContent, LegalContentParams, LegalContentQuery } from "../legal";

export const legalEndpoints = {
  /** Public, cookie-free, no database read: the content ships with the deploy. */
  content: defineEndpoint({
    id: "legal.content",
    method: "GET",
    path: "/api/content/legal/{id}",
    auth: "public",
    class: "P",
    cache: "public-static",
    publicStatic: { sMaxAge: 3_600, swr: 86_400, tags: ["legal"] },
    params: LegalContentParams,
    query: LegalContentQuery,
    response: LegalContent,
    summary: "A legal document (terms, privacy, cookies, licences, account deletion) as sections, for native screens",
  }),
} as const;
