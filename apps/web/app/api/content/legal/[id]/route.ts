// GET /api/content/legal/{id}[?audience=app|web][&platform=ios|android] (docs/native R28,
// docs/native/BACKEND-COMPLIANCE.md C4): Terms, Privacy, Cookies, Licences and Delete Your Account as sections an app
// draws as native text, from the documents the website's pages render (content/legal). `app`, the default, has no web
// price, no web checkout or guarantee and no link to /pricing. Public, cookie-free, CDN-cached; no database read.
import { legalEndpoints } from "@repo/contracts/http/registry";
import { legalContentFor } from "@/content/legal/api";
import { route } from "@/lib/api/route";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

export const GET = route(legalEndpoints.content, async (ctx) => legalContentFor(ctx.params.id, ctx.query));
