// GET /native/lichess (docs/native R8, 11 §4.3, B1b): the page a browser shows when the phone did not open the app's
// Lichess return link itself. lib/native/lichess-return.ts. Reads no session and writes nothing, the code least of all.
import { LICHESS_RETURN_HEADERS, lichessReturnHtml } from "@/lib/native/lichess-return";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(req: Request): Response {
  return new Response(lichessReturnHtml(new URL(req.url).searchParams), { status: 200, headers: LICHESS_RETURN_HEADERS });
}
