// Native 11 B14: the help center's content. Handler: WEB/app/api/help/route.ts.
import { defineEndpoint } from "../endpoint";
import { HelpData, HelpQuery } from "../help";

export const helpEndpoints = {
  /** Public, cookie-free, no database read: the content ships with the deploy. */
  content: defineEndpoint({
    id: "help.content",
    method: "GET",
    path: "/api/help",
    auth: "public",
    class: "P",
    cache: "public-static",
    publicStatic: { sMaxAge: 3_600, swr: 86_400, tags: ["help"] },
    query: HelpQuery,
    response: HelpData,
    summary: "The help center: topics, answers and popular articles",
  }),
} as const;
