// The member's answer to the AI coach question on the website (docs/native/BACKEND-COMPLIANCE.md C5): a PATCH of
// `prefs.ai`, the document the apps write too. The website asks only with COACH_AI_PERMISSION=everyone
// (lib/coach/ai-permission.server.ts); by default nothing here runs. No zod: the server validates.
import { api } from "@/lib/api/client";
import { endpoints } from "@/lib/api/endpoints";

export type AiPermissionAnswer = "allowed" | "declined";

export async function saveAiPermission(permission: AiPermissionAnswer): Promise<void> {
  await api(endpoints.prefs, { method: "PATCH", body: { ai: { permission } } });
}
