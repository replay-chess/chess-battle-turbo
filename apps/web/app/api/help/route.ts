// GET /api/help[?platform=web|ios|android] (native 11 B14): the help center's content (content/help.ts), so an app shows
// the current answers without a release. `platform` swaps the billing answers for the store that charges the reader
// (content/help-platform.ts); the default is what `/help` shows. Public, cookie-free, CDN-cached; no database read.
import { helpEndpoints } from "@repo/contracts/http/registry";
import { helpFor } from "@/content/help-platform";
import { route } from "@/lib/api/route";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route(helpEndpoints.content, async (ctx) => helpFor(ctx.query.platform));
