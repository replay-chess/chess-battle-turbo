// OG-2 `GET /og/position/<code>?v=<imageVersion>` (phase-09 plan §7.1, §9.3): the 1200×630 link preview of a shared
// position. Public (outside the middleware matcher, like every /og route); reads the same tagged loader as the page
// (`share:<code>`). The response rules live in ./position-image.tsx.
import type { NextRequest } from "next/server";
import { loadSharePublic } from "@/lib/data/shares";
import { positionImageResponse } from "./position-image";

export const dynamic = "force-dynamic";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return positionImageResponse(code, { load: loadSharePublic });
}
