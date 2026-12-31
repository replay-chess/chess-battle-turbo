// OG-1 `GET /og/challenge/<code>` (phase-09 plan §7.1, §7.6): the challenge's link preview for chat apps and social
// networks. Public, outside the middleware matcher; reads the same tagged loader as the accept page
// (`getChallengeRecord`: data cache 10 s, tag `challenge:<code>`). The response is built in ./challenge-image.tsx.
import type { NextRequest } from "next/server";
import { getChallengeRecord } from "@/lib/data/challenges";
import { challengeImageResponse } from "./challenge-image";

export const dynamic = "force-dynamic";

export async function GET(_request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return challengeImageResponse(code, { load: getChallengeRecord });
}
