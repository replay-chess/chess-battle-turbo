// GET /.well-known/assetlinks.json (docs/native 10 §11.2 B5): lib/native/association.ts. 404 while ANDROID_PACKAGE or
// ANDROID_CERT_SHA256 is not set.
import { androidAssetLinks, associationResponse } from "@/lib/native/association";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(): Response {
  return associationResponse(androidAssetLinks());
}
