// GET /.well-known/apple-app-site-association (docs/native 10 §11.2 B5): lib/native/association.ts. 404 while IOS_APP_ID
// is not set. Read at request time, so the id can be set without a rebuild.
import { appleAssociation, associationResponse } from "@/lib/native/association";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(): Response {
  return associationResponse(appleAssociation());
}
