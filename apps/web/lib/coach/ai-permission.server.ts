// The member's permission to send their games and questions to the AI coach's model provider (docs/native R16;
// 12-toolchain-and-stores.md §8 item 2, §4.2). The stores ask an app to show a consent screen before personal data goes
// to a third-party AI; the answer is `prefs.ai` { permission: unset | allowed | declined, version, at }.
//
// Who must have said yes, by COACH_AI_PERMISSION:
//   native    (default) a request of the iOS or Android app (`x-rc-client`). The website is exactly as before.
//   everyone  every client. The website then asks with features/coach/AiPermissionDialog.tsx at the first question, and
//             Settings › Account has the switch (docs/native/BACKEND-COMPLIANCE.md C5: on in production at launch).
//
// Enforced before any model call: CO-3 and CO-4 answer 403 `forbidden {reason: "ai_permission_required", version}`; the
// hint keeps its template text. The worker's review text reads the same preference (aiBackgroundAllowed()).
import { AI_PERMISSION_VERSION, aiAllowed, aiPermissionForEveryone } from "@repo/contracts/http/preferences.plain";
import { getPreferences } from "@repo/domain/prefs/getPreferences";
import { ApiError } from "@/lib/api/api-error";
import { getRouteDeps } from "@/lib/api/context";
import { nativeClientOf } from "@/lib/api/native-client";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

type Env = Readonly<Record<string, string | undefined>>;

type Asked = { req: { headers: { get(name: string): string | null } }; viewer: { id: bigint } | null };

export type AiPermissionDeps = {
  env: Env;
  /** `prefs.ai` of the member (one statement on user_settings_pkey). */
  readAi(userId: bigint): Promise<{ permission: string; version: number }>;
};

const defaults = (): AiPermissionDeps => ({
  env: getRouteDeps().env,
  readAi: async (userId) => (await getPreferences(rawDb(prisma), userId)).prefs.ai,
});

/** Whether this request needs an answer the member has not given (no read at all for the website by default). */
export async function aiPermissionMissing(ctx: Asked, deps: AiPermissionDeps = defaults()): Promise<boolean> {
  if (!nativeClientOf(ctx.req.headers) && !aiPermissionForEveryone(deps.env)) return false;
  return !aiAllowed(await deps.readAi(ctx.viewer!.id));
}

/** Settings › Account on the website: is the coach allowed. null (and no read) while the website does not ask. */
export async function websiteAiPermission(userId: bigint, deps: AiPermissionDeps = defaults()): Promise<boolean | null> {
  if (!aiPermissionForEveryone(deps.env)) return null;
  return aiAllowed(await deps.readAi(userId));
}

export async function assertAiPermission(ctx: Asked, deps?: AiPermissionDeps): Promise<void> {
  if (!(await aiPermissionMissing(ctx, deps))) return;
  throw new ApiError("forbidden", {
    message: "Allow the AI coach before you ask it a question.",
    details: { reason: "ai_permission_required", version: AI_PERMISSION_VERSION },
  });
}
