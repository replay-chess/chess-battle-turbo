// /llms.txt (FIX-1, verify-1 plan M6): content/llms.ts, chosen at build time by NEXT_PUBLIC_PUBLIC_V3. Static, served
// from the CDN like the file it replaces (public/llms.txt, removed: a public file and a route cannot share a path).
import { LLMS_LEGACY, LLMS_V3 } from "@/content/llms";
import { PUBLIC_V3 } from "@/lib/p11/switches";

export const dynamic = "force-static";

export function GET(): Response {
  return new Response(PUBLIC_V3 ? LLMS_V3 : LLMS_LEGACY, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "public, max-age=0, must-revalidate",
    },
  });
}
